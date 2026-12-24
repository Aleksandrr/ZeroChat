import { describe, expect,it } from 'vitest';

import type { CommandType } from '../command-validators';
import {
  createCommandMetadata,
  validateCommandPayload,
} from '../command-validators';

describe('Command Validators (Frontend)', () => {
  describe('validateCommandPayload', () => {
    it('should validate message.delete payload', () => {
      const payload = {
        messageId: '123e4567-e89b-12d3-a456-426614174000',
        chatId: '223e4567-e89b-12d3-a456-426614174000',
        deleteForEveryone: true,
      };

      const result = validateCommandPayload('message.delete', payload);
      expect(result).toEqual(payload);
    });

    it('should throw for invalid messageId (bad chars / too short)', () => {
      const payload = {
        messageId: '!!short!!', // Fails the backend-id schema (charset/length)
        chatId: '223e4567-e89b-12d3-a456-426614174000',
        deleteForEveryone: true,
      };

      expect(() => validateCommandPayload('message.delete', payload)).toThrow('Invalid ID');
    });

    it('should accept backend cuid ids', () => {
      const payload = {
        messageId: 'cmt87a6kd0001mqo23bs24lc', // Prisma cuid
        chatId: 'cmt8866m70008mqo25fi3l6oo',
        deleteForEveryone: true,
      };

      const result = validateCommandPayload('message.delete', payload);
      expect(result.messageId).toBe('cmt87a6kd0001mqo23bs24lc');
    });

    it('should throw for invalid chatId (bad chars)', () => {
      const payload = {
        messageId: '123e4567-e89b-12d3-a456-426614174000',
        chatId: 'invalid chat id!', // Fails the backend-id schema (spaces/!)
        deleteForEveryone: true,
      };

      expect(() => validateCommandPayload('message.delete', payload)).toThrow('Invalid ID');
    });

    it('should validate message.edit payload with content length check', () => {
      const payload = {
        messageId: '123e4567-e89b-12d3-a456-426614174000',
        chatId: '223e4567-e89b-12d3-a456-426614174000',
        content: 'Hello, world!',
        editTimestamp: Date.now(),
      };

      const result = validateCommandPayload('message.edit', payload);
      expect(result.content).toBe('Hello, world!');
    });

    it('should throw for message.edit content too long', () => {
      const payload = {
        messageId: '123e4567-e89b-12d3-a456-426614174000',
        chatId: '223e4567-e89b-12d3-a456-426614174000',
        content: 'a'.repeat(10001),
        editTimestamp: Date.now(),
      };

      expect(() => validateCommandPayload('message.edit', payload)).toThrow('too long');
    });

    it('should validate chat.mute with null mutedUntil', () => {
      const payload = {
        chatId: '123e4567-e89b-12d3-a456-426614174000',
        mutedUntil: null,
      };

      const result = validateCommandPayload('chat.mute', payload);
      expect(result.mutedUntil).toBeNull();
    });

    it('should validate chat.mute with valid datetime', () => {
      const payload = {
        chatId: '123e4567-e89b-12d3-a456-426614174000',
        mutedUntil: new Date(Date.now() + 3600000).toISOString(),
      };

      const result = validateCommandPayload('chat.mute', payload);
      expect(result).toEqual(payload);
    });

    it('should throw for unknown command type', () => {
      const payload = { chatId: '123' };
      expect(() => validateCommandPayload('unknown.command' as unknown as CommandType, payload)).toThrow('Unknown command type');
    });
  });

  describe('createCommandMetadata', () => {
    it('should create valid metadata', () => {
      const metadata = createCommandMetadata(
        'user-123',
        'device-123',
        1,
        'normal',
        false
      );

      expect(metadata).toEqual({
        version: 1,
        issuer: {
          userId: 'user-123',
          deviceId: 'device-123',
          signalDeviceId: 1,
        },
        priority: 'normal',
        encrypted: false,
        createdAt: expect.any(Number),
      });
    });

    it('should handle optional signalDeviceId', () => {
      const metadata = createCommandMetadata(
        'user-123',
        'device-123',
        undefined,
        'high',
        true
      );

      expect(metadata.issuer.signalDeviceId).toBeUndefined();
      expect(metadata.priority).toBe('high');
      expect(metadata.encrypted).toBe(true);
    });
  });

  describe('All command schemas', () => {
    const commandTypes = [
      'message.delete', 'message.edit', 'message.pin', 'message.unpin',
      'message.react', 'message.unreact',
      'chat.delete', 'chat.leave', 'chat.update', 'chat.mute', 'chat.unmute',
      'chat.pin', 'chat.unpin', 'chat.archive', 'chat.unarchive',
      'folder.create', 'folder.update', 'folder.delete',
      'folder.add_chat', 'folder.remove_chat', 'folder.reorder',
      'participant.add', 'participant.remove', 'participant.role_update',
      'system.clear_chat',
    ];

    it('should have validator function for each command type', () => {
      // All command types should be handled in validateCommandPayload
      for (const cmd of commandTypes) {
        expect(() => validateCommandPayload(cmd as unknown as CommandType, {})).not.toThrow('Unknown command type');
      }
    });
  });
});

// ==================== GV2 private groups (feature 2026-12-23) ====================

describe('GV2 participant command payloads', () => {
  const chatId = 'cmt8866m70008mqo25fi3l6oo';
  const userId = 'cmt87a6kd0001mqo23bs24lc';

  it('validates participant.accept', () => {
    const result = validateCommandPayload('participant.accept', { chatId });
    expect(result).toEqual({ chatId });
  });

  it('validates participant.accept even with unknown extra keys (they are ignored, like other validators)', () => {
    // Validators are non-strict by design (same as message.delete etc.):
    // unknown keys pass through, the backend zod layer does the final check.
    const result = validateCommandPayload('participant.accept', { chatId, userId });
    expect(result.chatId).toBe(chatId);
  });

  it('validates participant.decline', () => {
    const result = validateCommandPayload('participant.decline', { chatId });
    expect(result).toEqual({ chatId });
  });

  it('validates participant.ban with an optional reason', () => {
    const result = validateCommandPayload('participant.ban', {
      chatId,
      userId,
      reason: 'spam',
    });
    expect(result).toEqual({ chatId, userId, reason: 'spam' });
  });

  it('rejects participant.ban with an over-long reason', () => {
    expect(() =>
      validateCommandPayload('participant.ban', { chatId, userId, reason: 'x'.repeat(201) }),
    ).toThrow();
  });

  it('validates participant.unban', () => {
    const result = validateCommandPayload('participant.unban', { chatId, userId });
    expect(result).toEqual({ chatId, userId });
  });
});

describe('GV2 system event payloads', () => {
  const base = {
    chatId: 'cmt8866m70008mqo25fi3l6oo',
    userId: 'cmt87a6kd0001mqo23bs24lc',
    username: 'alice',
  };

  it('validates system.participant_invited', () => {
    const payload = { ...base, invitedAt: 1700000000000, inviterId: 'cmt87a6kd0001mqo23bs24lc' };
    const result = validateCommandPayload('system.participant_invited', payload);
    expect(result.invitedAt).toBe(1700000000000);
  });

  it('rejects system.participant_invited without inviterId', () => {
    const payload = { ...base, invitedAt: 1700000000000 };
    expect(() =>
      validateCommandPayload('system.participant_invited', payload),
    ).toThrow();
  });

  it('validates system.participant_left with reason=banned', () => {
    const payload = { ...base, leftAt: 1700000000000, reason: 'banned' as const };
    const result = validateCommandPayload('system.participant_left', payload);
    expect(result).toEqual(payload);
  });

  it('rejects system.participant_left with an unknown reason', () => {
    const payload = { ...base, leftAt: 1700000000000, reason: 'teleported' };
    expect(() =>
      validateCommandPayload('system.participant_left', payload),
    ).toThrow();
  });

  it('validates system.participant_unbanned', () => {
    const payload = {
      chatId: base.chatId,
      userId: base.userId,
      unbannedBy: 'cmt87a6kd0001mqo23bs24ld',
      unbannedAt: 1700000000000,
    };
    const result = validateCommandPayload('system.participant_unbanned', payload);
    expect(result).toEqual(payload);
  });
});
