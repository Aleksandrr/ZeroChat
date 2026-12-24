/**
 * Two-phase sync invite state machine (sync_invite / sync_accept /
 * sync_cancel / sync_reject). Extracted from the P2PSyncManager class
 * (RULES.md §1.11); the manager delegates 1:1.
 */

import type {
  WSSyncAcceptPayload,
  WSSyncCancelPayload,
  WSSyncInvitePayload,
  WSSyncRequestPayload,
} from '@/types/websocket';

/** Deps the coordinator needs from the owning P2PSyncManager. */
export interface SyncInviteCoordinatorDeps {
  send: (type: string, payload: unknown) => Promise<void>;
  deviceId: string;
  updateStatus: (updates: Record<string, unknown>) => void;
  getVectorClock: () => Record<string, number>;
}

// ==================== Constants ====================

const INVITE_SENT_KEY = 'p2p_invite_sent';
const INVITE_TIMEOUT_MS = 30000; // 30 seconds
const INVITE_COOLDOWN_MS = 5 * 60 * 1000; // 5 minutes

/**
 * SyncInviteCoordinator — invites existing devices to sync history to a
 * new device, tracks the accept/cancel/timeout/reject phases and requests
 * history from the winning donor.
 */
export class SyncInviteCoordinator {
  private readonly deps: SyncInviteCoordinatorDeps;

  private inviteTimeoutId: ReturnType<typeof setTimeout> | null = null;
  private acceptedDeviceId: string | null = null;
  private deviceName: string | null = null;

  constructor(deps: SyncInviteCoordinatorDeps) {
    this.deps = deps;
  }

  /**
   * Set device name for sync invites
   */
  setDeviceName(name: string): void {
    this.deviceName = name;
  }

  /**
   * Send sync invite to all other devices
   * Called by new device to request history
   */
  async sendInvite(): Promise<void> {
    // Check cooldown to prevent spam
    const lastInvite = localStorage.getItem(INVITE_SENT_KEY);
    if (lastInvite) {
      const lastInviteTime = parseInt(lastInvite, 10);
      const elapsed = Date.now() - lastInviteTime;
      if (elapsed < INVITE_COOLDOWN_MS) {
        this.deps.updateStatus({
          invitePhase: 'timeout',
          inviteError: 'Please wait before sending another invite'
        });
        return;
      }
    }

    // Clear any previous state
    this.clearInviteTimeout();
    this.acceptedDeviceId = null;

    this.deps.updateStatus({
      isSyncing: true,
      invitePhase: 'inviting',
      error: null
    });

    try {
      const payload: WSSyncInvitePayload = {
        invitingDeviceId: this.deps.deviceId,
        invitingDeviceName: this.deviceName || undefined,
        timestamp: Date.now()
      };

      await this.deps.send('sync_invite', payload);

      // Store invite timestamp
      localStorage.setItem(INVITE_SENT_KEY, Date.now().toString());

      // Start timeout
      this.startInviteTimeout();

      this.deps.updateStatus({ invitePhase: 'waiting' });

    } catch (error) {
      console.error('[P2PSync] Failed to send sync invite:', error);
      this.deps.updateStatus({
        isSyncing: false,
        invitePhase: 'timeout',
        inviteError: error instanceof Error ? error.message : 'Failed to send invite'
      });
      throw error;
    }
  }

  /**
   * Handle sync accept from a donor device
   * Called when another device accepts the sync request
   */
  async handleSyncAccept(payload: WSSyncAcceptPayload): Promise<void> {
    // Clear timeout
    this.clearInviteTimeout();

    // Check if we already have an accept (race condition)
    if (this.acceptedDeviceId && this.acceptedDeviceId !== payload.acceptingDeviceId) {
      return;
    }

    this.acceptedDeviceId = payload.acceptingDeviceId;

    this.deps.updateStatus({
      invitePhase: 'accepted',
      donorDeviceId: payload.acceptingDeviceId,
      donorDeviceName: (payload as { acceptingDeviceName?: string }).acceptingDeviceName || 'Device',
      transferPhase: 'preparing'
    });

    // Now send sync_request to the accepting device
    try {
      await this.requestHistoryFromDevice(payload.acceptingDeviceId);
    } catch (error) {
      console.error('[P2PSync] Failed to request history from donor:', error);
      this.deps.updateStatus({
        isSyncing: false,
        transferPhase: 'error',
        error: error instanceof Error ? error.message : 'Failed to request history'
      });
    }
  }

  /**
   * Handle sync cancel
   * Called when another device accepted or timeout occurred
   */
  handleSyncCancel(payload: WSSyncCancelPayload): void {
    // Clear timeout
    this.clearInviteTimeout();

    if (payload.reason === 'accepted' && payload.acceptedByDeviceId !== this.acceptedDeviceId) {
      // Another device accepted, we should stop waiting
      this.deps.updateStatus({
        isSyncing: false,
        invitePhase: 'timeout',
        inviteError: 'Another device is already sending history'
      });
    } else if (payload.reason === 'no_devices') {
      this.deps.updateStatus({
        isSyncing: false,
        invitePhase: 'no_devices',
        inviteError: 'No other devices available for sync'
      });
    } else if (payload.reason === 'timeout') {
      this.deps.updateStatus({
        isSyncing: false,
        invitePhase: 'timeout',
        inviteError: 'Sync request timed out'
      });
    } else if (payload.reason === 'rejected') {
      this.deps.updateStatus({
        isSyncing: false,
        invitePhase: 'rejected',
        inviteError: 'Sync request was rejected'
      });
    }
  }

  /**
   * Request history from a specific device (after accept)
   */
  private async requestHistoryFromDevice(donorDeviceId: string): Promise<void> {
    const payload: WSSyncRequestPayload = {
      requestingDeviceId: this.deps.deviceId,
      vectorClock: this.deps.getVectorClock(),
    };

    // Include target device ID for direct routing
    await this.deps.send('sync_request', {
      ...payload,
      targetDeviceId: donorDeviceId
    });

    this.deps.updateStatus({ transferPhase: 'receiving' });
  }

  /**
   * Start invite timeout
   */
  private startInviteTimeout(): void {
    this.inviteTimeoutId = setTimeout(() => {
      this.deps.updateStatus({
        isSyncing: false,
        invitePhase: 'timeout',
        inviteError: 'No devices responded within 30 seconds'
      });
    }, INVITE_TIMEOUT_MS);
  }

  /**
   * Clear invite timeout
   */
  clearInviteTimeout(): void {
    if (this.inviteTimeoutId) {
      clearTimeout(this.inviteTimeoutId);
      this.inviteTimeoutId = null;
    }
  }
}
