import { describe, expect, it, vi } from 'vitest';

import { dispatchServerEvent, serverTypeForCanonical } from '../event-normalizer';

describe('event-normalizer', () => {
  describe('serverTypeForCanonical', () => {
    it('translates canonical names to the server WS types', () => {
      expect(serverTypeForCanonical('SESSION_SYNC')).toBe('session_sync');
      expect(serverTypeForCanonical('MESSAGE_RETRY')).toBe('message_retry');
      expect(serverTypeForCanonical('MESSAGE_DELIVERED')).toBe('delivery');
      expect(serverTypeForCanonical('MESSAGE_READ')).toBe('delivery');
      expect(serverTypeForCanonical('NEW_MESSAGE')).toBe('message');
      expect(serverTypeForCanonical('USER_ONLINE')).toBe('presence');
      expect(serverTypeForCanonical('USER_OFFLINE')).toBe('presence');
    });

    it('passes unknown names through unchanged', () => {
      expect(serverTypeForCanonical('command_event')).toBe('command_event');
      expect(serverTypeForCanonical('typing')).toBe('typing');
      expect(serverTypeForCanonical('SESSION_SYNC_EXTRA')).toBe('SESSION_SYNC_EXTRA');
    });
  });

  describe('dispatchServerEvent', () => {
    it('emits the envelope for "message" and fans out NEW_MESSAGE with the payload', () => {
      const emit = vi.fn();
      const serverMsg = { type: 'message', payload: { id: 'm1', content: 'hi' }, timestamp: 1 };
      dispatchServerEvent(serverMsg, emit);

      expect(emit).toHaveBeenCalledWith('message', serverMsg);
      expect(emit).toHaveBeenCalledWith('NEW_MESSAGE', { id: 'm1', content: 'hi' });
    });

    it('emits the envelope for SESSION_SYNC / MESSAGE_RETRY (wrappers unwrap .payload)', () => {
      const emit = vi.fn();
      dispatchServerEvent({ type: 'session_sync', payload: { userId: 'u1', deviceId: 2, reason: 'retry_request' } }, emit);
      expect(emit).toHaveBeenCalledWith('SESSION_SYNC', {
        type: 'session_sync',
        payload: { userId: 'u1', deviceId: 2, reason: 'retry_request' },
      });

      emit.mockClear();
      dispatchServerEvent({ type: 'message_retry', payload: { originalMessageId: 'm1' } }, emit);
      expect(emit).toHaveBeenCalledWith('MESSAGE_RETRY', {
        type: 'message_retry',
        payload: { originalMessageId: 'm1' },
      });
    });

    it('routes delivery status to MESSAGE_DELIVERED / MESSAGE_READ by status', () => {
      const emit = vi.fn();
      dispatchServerEvent({ type: 'delivery', payload: { messageId: 'm1', chatId: 'c1', status: 'delivered' } }, emit);
      expect(emit).toHaveBeenCalledWith('MESSAGE_DELIVERED', { messageId: 'm1', chatId: 'c1', status: 'delivered' });
      expect(emit).not.toHaveBeenCalledWith('MESSAGE_READ', expect.anything());

      emit.mockClear();
      dispatchServerEvent({ type: 'delivery', payload: { messageId: 'm1', chatId: 'c1', status: 'read' } }, emit);
      expect(emit).toHaveBeenCalledWith('MESSAGE_READ', { messageId: 'm1', chatId: 'c1', status: 'read' });
      expect(emit).not.toHaveBeenCalledWith('MESSAGE_DELIVERED', expect.anything());
    });

    it('emits presence payload plus USER_ONLINE / USER_OFFLINE fan-out', () => {
      const emit = vi.fn();
      dispatchServerEvent({ type: 'presence', payload: { userId: 'u1', status: 'online' } }, emit);
      expect(emit).toHaveBeenCalledWith('presence', { userId: 'u1', status: 'online' });
      expect(emit).toHaveBeenCalledWith('USER_ONLINE', { type: 'USER_ONLINE', payload: { userId: 'u1' } });
      expect(emit).not.toHaveBeenCalledWith('USER_OFFLINE', expect.anything());

      emit.mockClear();
      dispatchServerEvent({ type: 'presence', payload: { userId: 'u1', status: 'offline', lastSeen: '2024-01-01' } }, emit);
      expect(emit).toHaveBeenCalledWith('presence', { userId: 'u1', status: 'offline', lastSeen: '2024-01-01' });
      expect(emit).toHaveBeenCalledWith('USER_OFFLINE', { type: 'USER_OFFLINE', payload: { userId: 'u1' } });
    });

    it('emits call_* signaling with the FULL envelope', () => {
      const emit = vi.fn();
      const serverMsg = { type: 'call_offer', payload: { callId: 'c1', callerId: 'u1' } };
      dispatchServerEvent(serverMsg, emit);
      expect(emit).toHaveBeenCalledWith('call_offer', serverMsg);
    });

    it('emits the raw payload under the server type for everything else', () => {
      const emit = vi.fn();
      dispatchServerEvent({ type: 'command_event', payload: { commandType: 'chat.mute' } }, emit);
      expect(emit).toHaveBeenCalledWith('command_event', { commandType: 'chat.mute' });

      emit.mockClear();
      dispatchServerEvent({ type: 'typing', payload: { chatId: 'c1', userId: 'u1' } }, emit);
      expect(emit).toHaveBeenCalledWith('typing', { chatId: 'c1', userId: 'u1' });

      emit.mockClear();
      dispatchServerEvent({ type: 'read', payload: { chatId: 'c1' } }, emit);
      expect(emit).toHaveBeenCalledWith('read', { chatId: 'c1' });
    });

    it('ignores messages without a type', () => {
      const emit = vi.fn();
      dispatchServerEvent(null, emit);
      dispatchServerEvent(undefined, emit);
      dispatchServerEvent({ type: '' }, emit);
      expect(emit).not.toHaveBeenCalled();
    });
  });
});
