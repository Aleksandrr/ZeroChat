import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CommandBus } from '../command-bus';

// Mock dependencies
interface SentCommandMessage {
  type: string;
  payload: { command: string; payload?: unknown; metadata: { issuer: { userId: string; deviceId: string }; encrypted: boolean } };
  timestamp: number;
  id: string;
}
const mockWsSend = vi.fn<(message: { type: string; payload: unknown; timestamp: number; id: string }) => void>();
const mockEncrypt = vi.fn();
const mockDecrypt = vi.fn();
const mockGetCurrentUserId = vi.fn(() => 'user-123');
const mockGetCurrentDeviceId = vi.fn(() => 'device-123');
const mockGetSignalDeviceId = vi.fn(() => 1);
const mockGetRecipientDeviceIds = vi.fn(async (recipientId: string) => (recipientId === 'user-456' ? [7] : [1]));

// Helper to generate UUID
const uuid = () => '123e4567-e89b-12d3-a456-426614174000';

describe('CommandBus', () => {
  let commandBus: CommandBus;

  beforeEach(() => {
    vi.clearAllMocks();
    commandBus = new CommandBus(
      { maxRetries: 3, baseDelayMs: 1000, maxDelayMs: 30000 },
      {
        wsSend: mockWsSend,
        encrypt: mockEncrypt,
        decrypt: mockDecrypt,
        getCurrentUserId: mockGetCurrentUserId,
        getCurrentDeviceId: mockGetCurrentDeviceId,
        getSignalDeviceId: mockGetSignalDeviceId,
        getRecipientDeviceIds: mockGetRecipientDeviceIds,
      }
    );
  });

  describe('sendCommand', () => {
    it('should send command without encryption for server-mediated', async () => {
      const command = 'chat.mute';
      const payload = { chatId: uuid(), mutedUntil: null };

      mockWsSend.mockImplementation(() => Promise.resolve());

      const sendPromise = commandBus.sendCommand(command, payload, { chatId: payload.chatId, timeout: 5000 });

      // The validators module loads lazily (zod chunk — see command-bus.ts),
      // so the send path needs real module-load ticks, not a bare microtask.
      await vi.waitFor(() => expect(mockWsSend).toHaveBeenCalledTimes(1));
      const sentMessage = mockWsSend.mock.calls[0]![0] as SentCommandMessage;

      expect(sentMessage.type).toBe('command');
      expect(sentMessage.payload.command).toBe(command);
      expect(sentMessage.payload.payload).toEqual(payload);
      expect(sentMessage.payload.metadata.issuer.userId).toBe('user-123');
      expect(sentMessage.payload.metadata.issuer.deviceId).toBe('device-123');
      expect(sentMessage.payload.metadata.encrypted).toBe(false);
      expect(sentMessage.id).toBeDefined();

      const commandId = sentMessage.id;

      commandBus.handleCommandAck({
        commandId,
        commandType: command,
        status: 'executed',
      });

      const result = await sendPromise;
      expect(result).toBe(commandId);
    });

    it('should encrypt payload for P2P commands', async () => {
      const command = 'message.delete';
      const payload = { messageId: uuid(), chatId: uuid(), deleteForEveryone: true };
      const recipientId = 'user-456';

      mockEncrypt.mockResolvedValue({ body: 'encrypted-payload', type: 2 });
      mockWsSend.mockImplementation(() => Promise.resolve());

      const sendPromise = commandBus.sendCommand(
        command,
        payload,
        { recipientId, encrypt: true, timeout: 5000 } // P2P: no targetSignalDeviceId
      );

      // Wait for the lazy validator chunk + async encrypt + send
      await vi.waitFor(() => expect(mockWsSend).toHaveBeenCalledTimes(1));

      expect(mockEncrypt).toHaveBeenCalledWith(
        recipientId,
        7, // recipient's signalDeviceId resolved via getRecipientDeviceIds
        expect.any(String)
      );

      expect(mockWsSend).toHaveBeenCalledTimes(1);
      const sentMessage = mockWsSend.mock.calls[0]![0] as SentCommandMessage;
      expect(sentMessage.payload.payload).toMatchObject({
        encryptedBase64: 'encrypted-payload',
        encryptionType: 'signal_pqxdh',
        // routing hint extracted from the payload's chatId
        routingChatId: payload.chatId,
      });

      const commandId = sentMessage.id;
      commandBus.handleCommandAck({
        commandId,
        commandType: command,
        status: 'executed',
      });

      const result = await sendPromise;
      expect(result).toBe(commandId);
    });

    it('should generate unique commandId for each command', async () => {
      const command = 'chat.pin';
      const payload = { chatId: uuid() };

      mockWsSend.mockImplementation(() => Promise.resolve());

      const promise1 = commandBus.sendCommand(command, payload, { timeout: 5000 });
      await Promise.resolve();
      const commandId1 = (mockWsSend.mock.calls[0]![0] as SentCommandMessage).id;

      const promise2 = commandBus.sendCommand(command, payload, { timeout: 5000 });
      await Promise.resolve();
      const commandId2 = (mockWsSend.mock.calls[1]![0] as SentCommandMessage).id;

      commandBus.handleCommandAck({ commandId: commandId1, commandType: command, status: 'executed' });
      commandBus.handleCommandAck({ commandId: commandId2, commandType: command, status: 'executed' });

      const [result1, result2] = await Promise.all([promise1, promise2]);

      expect(result1).not.toBe(result2);
    });

    it('should throw when wsSend fails', async () => {
      const command = 'chat.mute';
      const payload = { chatId: uuid() };

      mockWsSend.mockImplementation(() => {
        throw new Error('Network error');
      });

      const sendPromise = commandBus.sendCommand(command, payload, { timeout: 5000 });

      await expect(sendPromise).rejects.toThrow('Network error');
    });

    it('should validate payload before sending', async () => {
      const command = 'message.delete';
      const payload = { messageId: '!!', chatId: uuid(), deleteForEveryone: true };

      mockWsSend.mockImplementation(() => Promise.resolve());

      const sendPromise = commandBus.sendCommand(command, payload, { timeout: 5000 });

      await expect(sendPromise).rejects.toThrow('Invalid ID');
      expect(mockWsSend).not.toHaveBeenCalled();
    });
  });

  describe('decryptCommandPayload', () => {
    it('should decrypt encrypted payload', async () => {
      const encryptedBase64 = btoa('encrypted-body');
      const senderId = 'user-456';
      const senderSignalDeviceId = 2;

      mockDecrypt.mockResolvedValue(JSON.stringify({ chatId: uuid(), action: 'mute' }));

      const result = await commandBus.decryptCommandPayload(
        encryptedBase64,
        senderId,
        senderSignalDeviceId
      );

      expect(mockDecrypt).toHaveBeenCalledWith(
        senderId,
        senderSignalDeviceId,
        expect.any(Uint8Array),
        2
      );
      expect(result).toEqual({ chatId: expect.any(String), action: 'mute' });
    });

    it('should throw on decryption failure', async () => {
      // Valid base64 so the decode step succeeds and decryptFn is invoked
      // (and fails) for both attempted message types.
      const encryptedBase64 = btoa('ciphertext-bytes');
      mockDecrypt.mockRejectedValue(new Error('Decryption failed'));

      await expect(
        commandBus.decryptCommandPayload(encryptedBase64, 'user-456', 2)
      ).rejects.toThrow('Failed to decrypt command payload');
      // Both message types (SignalMessage=2, PreKeySignalMessage=3) attempted.
      expect(mockDecrypt).toHaveBeenCalledTimes(2);
    });
  });

  describe('subscribeToCommandEvents', () => {
    it('should return unsubscribe function', () => {
      const callback = vi.fn();
      const unsubscribe = commandBus.subscribeToCommandEvents(callback);

      expect(typeof unsubscribe).toBe('function');
    });

    it('should allow multiple subscribers', () => {
      const callback1 = vi.fn();
      const callback2 = vi.fn();

      commandBus.subscribeToCommandEvents(callback1);
      commandBus.subscribeToCommandEvents(callback2);

      // @ts-expect-error - accessing private field for test assertion
      expect(commandBus.eventListeners.size).toBe(2);
    });

    it('should call subscribers on event', () => {
      const callback = vi.fn();
      commandBus.subscribeToCommandEvents(callback);

      void commandBus.handleCommandEvent({
        commandId: 'cmd-123',
        commandType: 'message.delete',
        payload: { messageId: uuid(), chatId: uuid() },
        timestamp: Date.now(),
      });

      expect(callback).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'event',
          commandId: 'cmd-123',
          commandType: 'message.delete',
        })
      );
    });
  });

  describe('retryFailedCommand', () => {
    it('should throw if command not found', async () => {
      await expect(commandBus.retryFailedCommand('non-existent')).rejects.toThrow('not found');
    });

    it('should reject after max retries', async () => {
      const commandId = uuid();
      const command = 'chat.pin';
      const payload = { chatId: uuid() };

      const commandBusAny = commandBus as unknown as { eventListeners: Map<string, unknown[]>; pendingCommands: Map<string, unknown> };
      commandBusAny.pendingCommands.set(commandId, {
        command,
        payload,
        timestamp: Date.now(),
        retryCount: 3, // maxRetries
        resolve: null,
        reject: null,
        options: {},
      });

      mockWsSend.mockImplementation(() => {
        throw new Error('Network error');
      });

      await expect(commandBus.retryFailedCommand(commandId)).rejects.toThrow('Max retries exceeded');
      expect(mockWsSend).not.toHaveBeenCalled();
    });

    it('should retry once and succeed', async () => {
      const commandId = uuid();
      const command = 'chat.pin';
      const payload = { chatId: uuid() };

      const commandBusAny = commandBus as unknown as { eventListeners: Map<string, unknown[]>; pendingCommands: Map<string, unknown> };
      commandBusAny.pendingCommands.set(commandId, {
        command,
        payload,
        timestamp: Date.now(),
        retryCount: 0,
        resolve: null,
        reject: null,
        options: {},
      });

      mockWsSend.mockImplementation(() => Promise.resolve());

      const retryPromise = commandBus.retryFailedCommand(commandId);

      // Fast-forward retry delay
      await new Promise(resolve => setTimeout(resolve, 1100));

      // Since wsSend succeeded, the command will be sent and waitForAck will wait for ack
      // We need to ack it to resolve
      commandBus.handleCommandAck({
        commandId,
        commandType: command,
        status: 'executed',
      });

      const result = await retryPromise;
      expect(result).toBe(commandId);
      expect(mockWsSend).toHaveBeenCalledTimes(1);
    });
  });

  describe('handleCommandAck', () => {
    it('should resolve pending command on executed status', async () => {
      const command = 'chat.mute';
      const payload = { chatId: uuid() };

      mockWsSend.mockImplementation(() => Promise.resolve());

      const sendPromise = commandBus.sendCommand(command, payload, { timeout: 5000 });

      await Promise.resolve();

      const sentMessage = mockWsSend.mock.calls[0]![0] as SentCommandMessage;
      const commandId = sentMessage.id;

      commandBus.handleCommandAck({
        commandId,
        commandType: command,
        status: 'executed',
      });

      const result = await sendPromise;
      expect(result).toBe(commandId);
    });

    it('should reject pending command on failed status', async () => {
      const command = 'chat.mute';
      const payload = { chatId: uuid() };

      mockWsSend.mockImplementation(() => Promise.resolve());

      const sendPromise = commandBus.sendCommand(command, payload, { timeout: 5000 });

      await Promise.resolve();

      const sentMessage = mockWsSend.mock.calls[0]![0] as SentCommandMessage;
      const commandId = sentMessage.id;

      commandBus.handleCommandAck({
        commandId,
        commandType: command,
        status: 'failed',
        error: { message: 'Permission denied' },
      });

      await expect(sendPromise).rejects.toThrow('Permission denied');
    });

    it('should ignore ack for unknown command', () => {
      commandBus.handleCommandAck({
        commandId: 'unknown',
        commandType: 'chat.mute',
        status: 'executed',
      });
    });
  });

  describe('handleCommandEvent', () => {
    it('should emit event for subscribers', () => {
      const callback = vi.fn();
      commandBus.subscribeToCommandEvents(callback);

      void commandBus.handleCommandEvent({
        commandId: 'cmd-123',
        commandType: 'message.delete',
        payload: { messageId: uuid(), chatId: uuid() },
        timestamp: Date.now(),
      });

      expect(callback).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'event',
          commandId: 'cmd-123',
          commandType: 'message.delete',
        })
      );
    });
  });

  describe('handleCommandError', () => {
    it('should reject pending command on error', async () => {
      const command = 'chat.mute';
      const payload = { chatId: uuid() };

      mockWsSend.mockImplementation(() => Promise.resolve());

      const sendPromise = commandBus.sendCommand(command, payload, { timeout: 5000 });

      await Promise.resolve();

      const sentMessage = mockWsSend.mock.calls[0]![0] as SentCommandMessage;
      const commandId = sentMessage.id;

      commandBus.handleCommandError({
        commandId,
        commandType: command,
        error: { message: 'Execution failed' },
      });

      await expect(sendPromise).rejects.toThrow('Execution failed');
    });

    it('should ignore error for unknown command', () => {
      commandBus.handleCommandError({
        commandId: 'unknown',
        commandType: 'chat.mute',
        error: { message: 'Some error' },
      });
    });
  });

  describe('clearPendingCommands', () => {
    it('should reject all pending commands', async () => {
      const command = 'chat.mute';
      const payload = { chatId: uuid() };

      mockWsSend.mockImplementation(() => Promise.resolve());

      const sendPromise1 = commandBus.sendCommand(command, payload, { timeout: 5000 });
      const sendPromise2 = commandBus.sendCommand(command, payload, { timeout: 5000 });

      await Promise.resolve();

      commandBus.clearPendingCommands();

      await expect(sendPromise1).rejects.toThrow('Command bus cleared');
      await expect(sendPromise2).rejects.toThrow('Command bus cleared');
    });
  });

  describe('updateAuthInfo', () => {
    it('should update auth info', () => {
      commandBus.updateAuthInfo('new-user', 'new-device', 5);
    });
  });
});
