/**
 * Command Bus types and defaults. Decomposed from lib/command-bus.ts
 * (RULES.md §1.11).
 */

import type { CommandType } from '@/types';

// ==================== Types ====================

export interface CommandBusConfig {
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

export interface PendingCommand {
  command: CommandType;
  payload: Record<string, unknown>;
  timestamp: number;
  retryCount: number;
  resolve: ((value: string) => void) | null;
  reject: ((error: Error) => void) | null;
  options: CommandOptions;
  /**
   * Set when ack/error arrives BEFORE waitForAck attaches resolve/reject.
   * Allows waitForAck to resolve/reject immediately instead of rejecting with "Command not found".
   */
  result?: { status: 'executed' | 'received' | 'failed' | 'error'; payload: unknown };
}

export interface CommandOptions {
  encrypt?: boolean | undefined;
  recipientId?: string | undefined;
  targetSignalDeviceId?: number | undefined;
  chatId?: string | undefined;
  priority?: CommandPriority | undefined;
  timeout?: number | undefined;
}

export interface CommandEvent {
  type: 'ack' | 'event' | 'error';
  commandId: string;
  commandType: CommandType;
  payload: Record<string, unknown>;
  result?: unknown;
  timestamp: number;
}


export type CommandEventCallback = (event: CommandEvent) => void;

export type CommandPriority = 'low' | 'normal' | 'high' | 'critical';

// ==================== Default Config ====================

export const DEFAULT_CONFIG: CommandBusConfig = {
  maxRetries: 3,
  baseDelayMs: 1000,
  maxDelayMs: 30000,
};

// ==================== Dependency Contracts ====================

/** Transport used by the bus to push frames to the server. */
export type CommandWsSend = (message: {
  type: string;
  payload: unknown;
  timestamp: number;
  id: string;
}) => void;

/** Signal encrypt function (recipientId, deviceId, plaintext). */
export type CommandEncryptFn = (
  recipientId: string,
  recipientDeviceId: number,
  message: string
) => Promise<{ body: string; type: number }>;

/** Signal decrypt function (senderId, deviceId, ciphertext, messageType). */
export type CommandDecryptFn = (
  senderId: string,
  senderDeviceId: number,
  message: Uint8Array,
  messageType: number
) => Promise<string>;

/** Resolves the RECIPIENT's active signal device ids (used for P2P encryption). */
export type CommandRecipientDeviceIdsFn = (recipientId: string) => Promise<number[]>;

export interface CommandBusDeps {
  wsSend: CommandWsSend;
  encrypt: CommandEncryptFn;
  decrypt: CommandDecryptFn;
  getCurrentUserId: () => string | null;
  getCurrentDeviceId: () => string | null;
  getSignalDeviceId: () => number | null;
  /** Returns the recipient's active signal device ids for P2P encryption. */
  getRecipientDeviceIds?: CommandRecipientDeviceIdsFn;
}
