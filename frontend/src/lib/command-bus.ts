/**
 * Command Bus - Unified command delivery system for ZeroChat
 *
 * Features:
 * - P2P encryption via Signal Protocol
 * - Server-mediated commands
 * - Multi-device synchronization
 * - Retry logic with exponential backoff
 * - Event subscription system
 * - Idempotency protection
 *
 * Decomposed (RULES.md §1.11): types/defaults in command-bus-types.ts,
 * crypto helpers in command-bus-crypto.ts; this module keeps the class
 * and the singleton, preserving the stable import surface.
 */

import { uuid } from '@/lib/utils/uuid';
import type { CommandType, EncryptedPayload } from '@/types';

import {
  decryptCommandPayloadBody,
  encryptCommandPayloadFor,
  type RecipientDevicesCacheEntry,
  resolveRecipientDeviceIdsCached,
} from './command-bus-crypto';
import {
  type CommandBusConfig,
  type CommandBusDeps,
  type CommandEvent,
  type CommandEventCallback,
  type CommandOptions,
  DEFAULT_CONFIG,
  type PendingCommand,
} from './command-bus-types';
import type * as CommandValidators from './command-validators';

// command-validators (and therefore zod, ~63 KB gzip) is loaded LAZILY
// (RULES.md §10.2: "тяжёлое — лениво"): it is the ONLY zod consumer on the
// startup path, so keeping it out of the initial chunk moves the whole
// validation library into an on-demand chunk. The constructor warm-starts
// the import so the first outgoing command does not pay the latency.
// Both call sites (sendCommand, retry) are async — the contract is unchanged.
interface CommandValidatorsModule {
  createCommandMetadata: typeof CommandValidators.createCommandMetadata;
  validateCommandPayload: typeof CommandValidators.validateCommandPayload;
}
let validatorsPromise: Promise<CommandValidatorsModule> | null = null;
function loadCommandValidators(): Promise<CommandValidatorsModule> {
  validatorsPromise ??= import('./command-validators');
  return validatorsPromise;
}

// Re-export the public type surface (import compatibility).
export type {
  CommandBusConfig,
  CommandEvent,
  CommandEventCallback,
  CommandOptions,
  CommandPriority,
} from './command-bus-types';

// ==================== CommandBus Class ====================

export class CommandBus {
  private config: CommandBusConfig;
  private pendingCommands: Map<string, PendingCommand>;
  private eventListeners: Set<CommandEventCallback>;
  private isProcessing: boolean;

  // Dependencies (injected)
  private wsSend: CommandBusDeps['wsSend'];
  private encryptFn: CommandBusDeps['encrypt'];
  private decryptFn: CommandBusDeps['decrypt'];
  /** Resolves the RECIPIENT's active signal device ids (used for P2P encryption). */
  private getRecipientDeviceIds: NonNullable<CommandBusDeps['getRecipientDeviceIds']>;
  // Cache: recipientId -> device ids (avoids a server round-trip per command).
  private recipientDevicesCache = new Map<string, RecipientDevicesCacheEntry>();
  private currentUserId: string | null;
  private currentDeviceId: string | null;
  private signalDeviceId: number | null;

  constructor(
    config: Partial<CommandBusConfig> = {},
    deps: CommandBusDeps
  ) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.pendingCommands = new Map();
    this.eventListeners = new Set();
    this.isProcessing = false;

    this.wsSend = deps.wsSend;
    this.encryptFn = deps.encrypt;
    this.decryptFn = deps.decrypt;
    this.getRecipientDeviceIds =
      deps.getRecipientDeviceIds ??
      (async () => {
        throw new Error('getRecipientDeviceIds not provided to CommandBus');
      });
    this.currentUserId = deps.getCurrentUserId();
    this.currentDeviceId = deps.getCurrentDeviceId();
    this.signalDeviceId = deps.getSignalDeviceId();
    // Warm-start the lazy validator chunk (zod) right after boot — it will
    // be needed by the first outgoing command; loading it now overlaps the
    // download with the app's own startup work instead of stalling a user
    // action later.
    void loadCommandValidators().catch(() => undefined);
  }

  // ==================== Public API ====================

  /**
   * Send a command
   */
  async sendCommand(
    command: CommandType,
    payload: Record<string, unknown>,
    options: CommandOptions = {}
  ): Promise<string> {
    // Validate payload (lazy zod chunk — see loadCommandValidators).
    const { validateCommandPayload, createCommandMetadata } = await loadCommandValidators();
    const validatedPayload = validateCommandPayload(command, payload);

    // Generate command ID
    const commandId = uuid();
    const now = Date.now();

    // Create metadata
    const metadata = createCommandMetadata(
      this.currentUserId!,
      this.currentDeviceId!,
      this.signalDeviceId || undefined,
      options.priority || 'normal',
      options.encrypt || false
    );

    const commandMessage = {
      commandId,
      command,
      payload: validatedPayload,
      metadata,
    };

    // Encrypt if needed
    let finalPayload: Record<string, unknown> | EncryptedPayload = validatedPayload;
    if (options.encrypt) {
      if (!options.recipientId && !options.targetSignalDeviceId) {
        throw new Error('Encryption requires recipientId or targetSignalDeviceId');
      }

      const encrypted = await encryptCommandPayloadFor(
        validatedPayload,
        options.recipientId!,
        {
          ...(options.targetSignalDeviceId
            ? { targetSignalDeviceId: options.targetSignalDeviceId }
            : {}),
          currentUserId: this.currentUserId!,
          encryptFn: this.encryptFn,
          resolveDeviceIds: (recipientId) =>
            resolveRecipientDeviceIdsCached(this.recipientDevicesCache, recipientId, this.getRecipientDeviceIds),
        }
      );
      // ROUTING HINT: the server cannot decrypt the payload, so it needs a
      // readable chatId to resolve the command_event recipients (chat
      // participants). Extracted from the validated payload — NOT a leak:
      // chat membership is already server-side metadata.
      const routingChatId =
        (validatedPayload as { chatId?: string }).chatId ??
        (options as { routingChatId?: string }).routingChatId;
      finalPayload = {
        ...encrypted,
        ...(routingChatId ? { routingChatId } : {}),
      } as EncryptedPayload;
    }

    // Create pending command
    const pending: PendingCommand = {
      command,
      payload: validatedPayload,
      timestamp: now,
      retryCount: 0,
      resolve: null,
      reject: null,
      options,
    };

    this.pendingCommands.set(commandId, pending);

    // Send via WebSocket
    try {
      this.wsSend({
        type: 'command',
        payload: { ...commandMessage, payload: finalPayload },
        timestamp: now,
        id: commandId,
      });
    } catch (error) {
      this.pendingCommands.delete(commandId);
      throw error;
    }

    // Wait for ack or timeout
    return this.waitForAck(commandId, options.timeout);
  }

  /**
   * Decrypt an encrypted command payload
   */
  async decryptCommandPayload(
    encryptedBase64: string,
    senderId: string,
    senderSignalDeviceId: number
  ): Promise<Record<string, unknown>> {
    return decryptCommandPayloadBody(encryptedBase64, senderId, senderSignalDeviceId, this.decryptFn);
  }

  /**
   * Subscribe to command events (ack, event, error)
   */
  subscribeToCommandEvents(callback: CommandEventCallback): () => void {
    this.eventListeners.add(callback);
    return () => this.eventListeners.delete(callback);
  }

  /**
   * Retry a failed command
   */
  async retryFailedCommand(commandId: string): Promise<string> {
    const pending = this.pendingCommands.get(commandId);
    if (!pending) {
      throw new Error(`Command ${commandId} not found or already completed`);
    }

    // Increment retry count
    pending.retryCount++;

    if (pending.retryCount > this.config.maxRetries) {
      this.pendingCommands.delete(commandId);
      const error = new Error(`Max retries exceeded for command ${commandId}`);
      pending.reject?.(error);
      throw error;
    }

    // Calculate delay with exponential backoff
    const delay = Math.min(
      this.config.baseDelayMs * Math.pow(2, pending.retryCount - 1),
      this.config.maxDelayMs
    );

    await this.sleep(delay);

    // Resend command
    const now = Date.now();
    const { createCommandMetadata } = await loadCommandValidators();
    const metadata = createCommandMetadata(
      this.currentUserId!,
      this.currentDeviceId!,
      this.signalDeviceId || undefined,
      pending.options.priority || 'normal',
      pending.options.encrypt || false
    );

    const commandMessage = {
      commandId,
      command: pending.command,
      payload: pending.payload,
      metadata,
    };

    this.wsSend({
      type: 'command',
      payload: commandMessage,
      timestamp: now,
      id: commandId,
    });

    return this.waitForAck(commandId);
  }

  /**
   * Handle incoming command_ack
   */
  handleCommandAck(payload: Record<string, unknown>): void {
    const { commandId, status } = payload as { commandId: string; status: string };
    const pending = this.pendingCommands.get(commandId);

    if (!pending) {
      return; // Unknown command ID, ignore
    }

    if (status === 'executed' || status === 'received') {
      // Stash result so a late waitForAck can still resolve (race condition:
      // ack arrives before sendCommand's waitForAck attaches resolve/reject).
      pending.result = { status, payload: commandId };
      if (pending.resolve) {
        this.pendingCommands.delete(commandId);
        pending.resolve(commandId);
      }
    } else if (status === 'failed') {
      const error = new Error((payload as { error?: { message?: string } }).error?.message || 'Command failed');
      pending.result = { status: 'failed', payload: error };
      if (pending.reject) {
        this.pendingCommands.delete(commandId);
        pending.reject(error);
      }
    }

    // Emit event
    this.emitEvent({
      type: 'ack',
      commandId,
      commandType: payload.commandType as CommandType,
      payload,
      timestamp: Date.now(),
    });
  }

  /**
   * Handle incoming command_event
   */
    async handleCommandEvent(payload: Record<string, unknown>): Promise<void> {
    const { commandId, commandType, payload: eventPayload, result } = payload as {
      commandId: string;
      commandType: string;
      payload: Record<string, unknown>;
      result?: unknown;
    };

    // Emit event (with decrypted payload if needed)
    this.emitEvent({
      type: 'event',
      commandId,
      commandType: commandType as CommandType,
      payload: eventPayload,
      result,
      timestamp: Date.now(),
    });
  }


  /**
   * Handle incoming command_error
   */
  handleCommandError(payload: Record<string, unknown>): void {
    const { commandId } = payload as { commandId: string };

    // Try to find pending command
    const pending = this.pendingCommands.get(commandId);
    if (pending) {
      const error = new Error((payload as { error: { message: string } }).error.message);
      pending.result = { status: 'error', payload: error };
      if (pending.reject) {
        this.pendingCommands.delete(commandId);
        pending.reject(error);
      }
    }

    // Emit event
    this.emitEvent({
      type: 'error',
      commandId,
      commandType: payload.commandType as CommandType,
      payload,
      timestamp: Date.now(),
    });
  }

  /**
   * Clear all pending commands (e.g., on logout)
   */
  clearPendingCommands(): void {
    for (const [, pending] of this.pendingCommands) {
      const error = new Error('Command bus cleared');
      pending.reject?.(error);
    }
    this.pendingCommands.clear();
  }

  /**
   * Update current user/device info
   */
  updateAuthInfo(userId: string, deviceId: string, signalDeviceId?: number): void {
    this.currentUserId = userId;
    this.currentDeviceId = deviceId;
    this.signalDeviceId = signalDeviceId ?? null;
  }

  // ==================== Private Methods ====================

  private waitForAck(commandId: string, timeoutMs?: number): Promise<string> {
    return new Promise((resolve, reject) => {
      const pending = this.pendingCommands.get(commandId);
      if (!pending) {
        reject(new Error(`Command ${commandId} not found`));
        return;
      }

      // Race-condition guard: ack/error arrived before waitForAck attached
      // resolve/reject. Resolve immediately from stashed result.
      if (pending.result) {
        this.pendingCommands.delete(commandId);
        const { status, payload } = pending.result;
        if (status === 'executed' || status === 'received') {
          resolve(payload as string);
        } else {
          reject(payload as Error);
        }
        return;
      }

      pending.resolve = resolve;
      pending.reject = reject;

      const timeout = timeoutMs ?? 30000; // 30 seconds default
      setTimeout(() => {
        if (this.pendingCommands.has(commandId)) {
          this.pendingCommands.delete(commandId);
          reject(new Error(`Command ${commandId} timed out`));
        }
      }, timeout);
    });
  }

  private emitEvent(event: CommandEvent): void {
    for (const listener of this.eventListeners) {
      try {
        listener(event);
      } catch (error) {
        console.error('[CommandBus] Event listener error:', error);
      }
    }
  }

  /**
   * Subscribe to command events
   */
  on(listener: CommandEventCallback): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

// ==================== Singleton Instance ====================

let commandBusInstance: CommandBus | null = null;

export function createCommandBus(
  config: Partial<CommandBusConfig> = {},
  deps: CommandBusDeps
): CommandBus {
  if (!commandBusInstance) {
    commandBusInstance = new CommandBus(config, deps);
  }
  return commandBusInstance;
}

export function getCommandBus(): CommandBus | null {
  return commandBusInstance;
}

export function resetCommandBus(): void {
  commandBusInstance = null;
}
