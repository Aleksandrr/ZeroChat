// Export all handler functions

// Auth handlers
export { handleAuthMessage, handlePreKeyMessage } from './auth-handlers.js';

// Presence handlers
export { handleHeartbeat, handlePing, handleTypingMessage, broadcastPresence } from './presence-handlers.js';

// Message handlers
export { handleAckMessage, handleMessageRetry, handleMarkRead } from './message-handlers.js';

// Multi-device handlers
export { handleMultiDeviceMessage } from './multi-device-handlers.js';
export { handleFavoritesMessage } from './favorites-handlers.js';

// Sync handlers (Sesame protocol)
export {
  handleSessionSync,
  handleSyncRequest,
  handleSyncHistory,
  handleSyncAck,
} from './sync-handlers.js';
export {
  handleDeviceOnline,
  notifyDeviceOnline,
} from './device-presence.js';
export {
  handleMessageAck,
  resetStaleDelivering,
} from './message-ack.js';
export {
  handleClientReady,
  sendPendingMessages,
} from './pending-delivery.js';

// P2P Sync handlers
export {
  handleSyncInvite,
  handleSyncAccept,
  handleSyncCancel,
  handleSyncReject
} from './p2p-sync-handlers.js';

// Group handlers
export {
  handleGroupMessage,
} from './group-handlers.js';
export {
  handleGroupKeyUpdate,
  handleGroupSync,
  handleSenderKeyDistribution
} from './group-key-handlers.js';

// Command Bus handlers
export { handleCommand } from './command-handlers.js';

// WebRTC Call handlers
export {
  handleCallOffer,
  handleCallAnswer,
  handleCallReject,
  handleCallEnd,
  handleCallBusy,
} from './call-handlers.js';

// Unified LiveKit call handlers (social-layer relay)
export {
  handleCallGroupStart,
  handleCallGroupJoin,
  handleCallGroupLeave,
  handleCallGroupDecline,
  handleCallGroupEnd,
} from './call-group-handlers.js';
