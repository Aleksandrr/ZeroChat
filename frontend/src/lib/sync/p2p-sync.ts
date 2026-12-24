/**
 * P2P Multi-Device Sync Manager — history transfer + status surface.
 *
 * Decomposed (RULES.md §1.11) from the single 737-line p2p-sync.ts:
 * Signal crypto helpers live in p2p-sync-crypto.ts, the two-phase invite
 * state machine in p2p-sync-invite.ts (SyncInviteCoordinator). This module
 * keeps the stable import surface (P2PSyncManager + factory + types).
 */

import type { ContactRecord, StoredMessage } from '@/lib/messages/db';
import { getAllContacts, getAllMessages, initMessagesDB, storeContacts, storeMessages } from '@/lib/messages/db';
import { base64ToUint8Array,uint8ArrayToBase64 } from '@/lib/utils/buffer';
import type {
  VectorClock,
  WSSyncAcceptPayload,
  WSSyncAckPayload,
  WSSyncCancelPayload,
  WSSyncHistoryPayload,
  WSSyncRequestPayload} from '@/types/websocket';

import {
  decryptHistoryFromDevice,
  encryptHistoryForDevice,
  type FetchPreKeyBundleFn,
} from './p2p-sync-crypto';
import { SyncInviteCoordinator } from './p2p-sync-invite';

// ==================== Types ====================

export interface P2PSyncConfig {
  send: (type: string, payload: unknown) => Promise<void>;
  deviceId: string;
  userId: string;
  getSignalDeviceId: () => number | null;
  /**
   * Function to fetch PreKeyBundle for another device of the same user.
   * This is needed to establish Signal Protocol sessions between devices.
   */
  fetchPreKeyBundle?: FetchPreKeyBundleFn | undefined;
}

export interface SyncStatus {
  isSyncing: boolean;
  lastSyncAt: number | null;
  error: string | null;
  vectorClock: VectorClock;
  // Two-phase sync fields
  invitePhase: 'idle' | 'inviting' | 'waiting' | 'accepted' | 'rejected' | 'timeout' | 'no_devices';
  inviteError?: string | undefined;
  // Progress tracking
  transferProgress: { current: number; total: number } | null;
  transferPhase: 'idle' | 'preparing' | 'sending' | 'receiving' | 'done' | 'error';
  // Donor device info (for UI)
  donorDeviceId?: string | undefined;
  donorDeviceName?: string | undefined;
}

export interface HistoryData {
  messages: StoredMessage[];
  contacts: ContactRecord[];        // Address book for P2P sync
  vectorClock: VectorClock;
}

// ==================== Constants ====================

const VECTOR_CLOCK_KEY = 'p2p_vector_clock';

// ==================== Helper Functions ====================

/**
 * Convert string to Uint8Array
 */
function stringToUint8Array(str: string): Uint8Array {
  return new TextEncoder().encode(str);
}

/**
 * Convert Uint8Array to string
 */
function uint8ArrayToString(arr: Uint8Array): string {
  return new TextDecoder().decode(arr);
}

// ==================== P2PSyncManager Class ====================

export class P2PSyncManager {
  private send: (type: string, payload: unknown) => Promise<void>;
  private deviceId: string;
  private userId: string;
  private getSignalDeviceId: () => number | null;
  private fetchPreKeyBundle?: FetchPreKeyBundleFn | undefined;

  private syncStatus: SyncStatus = {
    isSyncing: false,
    lastSyncAt: null,
    error: null,
    vectorClock: {},
    invitePhase: 'idle',
    transferProgress: null,
    transferPhase: 'idle',
  };

  private statusListeners = new Set<(status: SyncStatus) => void>();

  // Two-phase sync coordinator (invite/accept/cancel/timeout)
  private invite: SyncInviteCoordinator;

  constructor(config: P2PSyncConfig) {
    this.send = config.send;
    this.deviceId = config.deviceId;
    this.userId = config.userId;
    this.getSignalDeviceId = config.getSignalDeviceId;
    this.fetchPreKeyBundle = config.fetchPreKeyBundle;
    this.invite = new SyncInviteCoordinator({
      send: this.send,
      deviceId: this.deviceId,
      updateStatus: (updates) => this.updateStatus(updates as Partial<SyncStatus>),
      getVectorClock: () => this.getVectorClock(),
    });
  }

  // ==================== Public Methods ====================

  /**
   * Get current sync status
   */
  getStatus(): SyncStatus {
    return { ...this.syncStatus };
  }

  /**
   * Subscribe to sync status changes
   */
  subscribeToStatus(callback: (status: SyncStatus) => void): () => void {
    this.statusListeners.add(callback);
    return () => this.statusListeners.delete(callback);
  }

  /**
   * Get current vector clock from localStorage
   */
  getVectorClock(): VectorClock {
    try {
      const saved = localStorage.getItem(VECTOR_CLOCK_KEY);
      if (saved) {
        return JSON.parse(saved);
      }
    } catch (error) {
      console.error('[P2PSync] Failed to load vector clock:', error);
    }
    return {};
  }

  /**
   * Save vector clock to localStorage
   */
  private saveVectorClock(vc: VectorClock): void {
    try {
      localStorage.setItem(VECTOR_CLOCK_KEY, JSON.stringify(vc));
    } catch (error) {
      console.error('[P2PSync] Failed to save vector clock:', error);
    }
  }

  /**
   * Increment vector clock for this device
   */
  private incrementVectorClock(): VectorClock {
    const vc = this.getVectorClock();
    vc[this.deviceId] = (vc[this.deviceId] || 0) + 1;
    this.saveVectorClock(vc);
    return vc;
  }

  /**
   * Merge vector clocks (take max for each device)
   */
  private mergeVectorClocks(vc1: VectorClock, vc2: VectorClock): VectorClock {
    const merged: VectorClock = { ...vc1 };
    for (const [deviceId, seq] of Object.entries(vc2)) {
      merged[deviceId] = Math.max(merged[deviceId] || 0, seq);
    }
    return merged;
  }

  /**
   * Request history from other devices
   * Called when a new device comes online
   */
  async requestHistory(): Promise<void> {
    this.updateStatus({ isSyncing: true, error: null });

    try {
      const payload: WSSyncRequestPayload = {
        requestingDeviceId: this.deviceId,
        vectorClock: this.getVectorClock(),
      };

      await this.send('sync_request', payload);
    } catch (error) {
      console.error('[P2PSync] Failed to request history:', error);
      this.updateStatus({
        isSyncing: false,
        error: error instanceof Error ? error.message : 'Failed to request history'
      });
      throw error;
    }
  }

   /**
    * Prepare and encrypt history for a requesting device
    * Called when receiving a sync_request from another device
    *
    * @param requestingDeviceId - UUID of the requesting device
    * @param requestingSignalDeviceId - Signal Protocol device ID (1-127) for encryption
    */
   async prepareHistory(requestingDeviceId: string, requestingSignalDeviceId?: number): Promise<WSSyncHistoryPayload> {
     try {
       // Collect history from IndexedDB
       const historyData = await this.collectHistory();

        // Serialize history to JSON (including contacts)
        const historyJson = JSON.stringify({
          messages: historyData.messages,
          contacts: historyData.contacts,
          vectorClock: historyData.vectorClock,
        });

       // Encrypt history using Signal Protocol
       // We encrypt to ourselves (same user, different device)
       const historyBytes = stringToUint8Array(historyJson);

       // Use Signal Protocol to encrypt for the requesting device
       // The requesting device is the same user, so we encrypt to our own other device
       const encrypted = await encryptHistoryForDevice(
         historyBytes,
         requestingSignalDeviceId,
         this.fetchPreKeyBundle
       );

       const payload: WSSyncHistoryPayload = {
         targetDeviceId: requestingDeviceId,
         senderDeviceId: this.deviceId,
         senderSignalDeviceId: this.getSignalDeviceId() || undefined,
         encryptedHistory: uint8ArrayToBase64(encrypted),
         vectorClock: this.incrementVectorClock(),
       };

       return payload;
     } catch (error) {
       console.error('[P2PSync] Failed to prepare history:', error);
       throw error;
     }
   }

  /**
   * Send prepared history to a requesting device
   */
  async sendHistory(payload: WSSyncHistoryPayload): Promise<void> {
    await this.send('sync_history', payload);
  }

   /**
    * Apply received history to local storage
    * Called when receiving sync_history from another device
    */
   async applyHistory(payload: WSSyncHistoryPayload): Promise<void> {
     this.updateStatus({ isSyncing: true, error: null });

     try {
       // Decrypt history
       const encryptedBytes = base64ToUint8Array(payload.encryptedHistory);
       const decryptedBytes = await decryptHistoryFromDevice(encryptedBytes, payload.senderSignalDeviceId);
       const historyJson = uint8ArrayToString(decryptedBytes);

       // Parse history
       const history: HistoryData = JSON.parse(historyJson);

        // Apply messages to IndexedDB
        await initMessagesDB();
        if (history.messages.length > 0) {
          await storeMessages(history.messages);
        }

        // Apply contacts to IndexedDB (P2P sync for address book only)
        if (history.contacts && history.contacts.length > 0) {
          try {
            await storeContacts(history.contacts);
          } catch (contactError) {
            console.error('[P2PSync] Failed to store contacts, but continuing:', contactError);
            // Don't throw - contacts sync should not block message sync
          }
        }
        // Note: user_cache is NOT synchronized (local only)

       // Merge vector clocks
       const mergedVC = this.mergeVectorClocks(this.getVectorClock(), payload.vectorClock);
       mergedVC[this.deviceId] = (mergedVC[this.deviceId] || 0) + 1;
       this.saveVectorClock(mergedVC);

       // Send acknowledgment
       await this.sendAck(mergedVC);

       this.updateStatus({
         isSyncing: false,
         lastSyncAt: Date.now(),
         vectorClock: mergedVC
       });

     } catch (error) {
       console.error('[P2PSync] Failed to apply history:', error);
       this.updateStatus({
         isSyncing: false,
         error: error instanceof Error ? error.message : 'Failed to apply history'
       });
       throw error;
     }
   }

  /**
   * Send acknowledgment after applying history
   */
  async sendAck(vectorClock: VectorClock): Promise<void> {
    const payload: WSSyncAckPayload = {
      deviceId: this.deviceId,
      newVectorClock: vectorClock,
    };

    await this.send('sync_ack', payload);
  }

  // ==================== Private Methods ====================

  /**
   * Update sync status and notify listeners
   */
  private updateStatus(updates: Partial<SyncStatus>): void {
    this.syncStatus = { ...this.syncStatus, ...updates };
    this.statusListeners.forEach(callback => callback(this.syncStatus));
  }

    /**
     * Collect history from IndexedDB for synchronization
     */
    private async collectHistory(): Promise<HistoryData> {
      await initMessagesDB();

      // Get all messages from IndexedDB
      const allMessages = await getAllMessages();

      // Get all contacts from IndexedDB (for P2P sync)
      const allContacts = await getAllContacts();

      return {
        messages: allMessages,
        contacts: allContacts,
        vectorClock: this.getVectorClock(),
      };
    }

  // ==================== Two-Phase Sync (delegation) ====================

  /**
   * Set device name for sync invites
   */
  setDeviceName(name: string): void {
    this.invite.setDeviceName(name);
  }

  /**
   * Send sync invite to all other devices
   * Called by new device to request history
   */
  async sendInvite(): Promise<void> {
    return this.invite.sendInvite();
  }

  /**
   * Handle sync accept from a donor device
   * Called when another device accepts the sync request
   */
  async handleSyncAccept(payload: WSSyncAcceptPayload): Promise<void> {
    return this.invite.handleSyncAccept(payload);
  }

  /**
   * Handle sync cancel
   * Called when another device accepted or timeout occurred
   */
  handleSyncCancel(payload: WSSyncCancelPayload): void {
    this.invite.handleSyncCancel(payload);
  }

  /**
   * Check if this device needs sync (empty vector clock)
   */
  needsSync(): boolean {
    const vc = this.getVectorClock();
    return Object.keys(vc).length === 0;
  }

  /**
   * Reset sync state
   */
  resetSyncState(): void {
    this.invite.clearInviteTimeout();
    this.updateStatus({
      isSyncing: false,
      invitePhase: 'idle',
      transferPhase: 'idle',
      transferProgress: null,
      error: null,
      donorDeviceId: undefined,
      donorDeviceName: undefined
    });
  }

  /**
   * Update transfer progress
   */
  updateTransferProgress(current: number, total: number): void {
    this.updateStatus({
      transferProgress: { current, total }
    });
  }

  /**
   * Mark transfer as complete
   */
  markTransferComplete(): void {
    this.updateStatus({
      isSyncing: false,
      transferPhase: 'done',
      transferProgress: null
    });
  }
}

// ==================== Factory Function ====================

/**
 * Create a P2P Sync Manager instance
 */
export function createP2PSyncManager(config: P2PSyncConfig): P2PSyncManager {
  return new P2PSyncManager(config);
}

export default P2PSyncManager;
