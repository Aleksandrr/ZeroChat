/**
 * Messages Persistence Module
 * Provides IndexedDB storage for decrypted messages
 */

export type {
  ChatMetadata,
  ContactRecord,
  MessageAttachment,
  MessageRecord,
  StoredMessage,
  UserCacheRecord,
} from './db';
export {
  // Contact operations
  addContact,
  // User cache operations
  cacheChatParticipants,
  cacheMessageSender,
  cleanupExpiredMessageRecords,
  clearAllContacts,
  clearAllMessages,
  clearAllUserCache,
  clearChatCache,
  clearStaleUserCache,
  deleteChatAttachments,
  deleteChatMessages,
  deleteChatMetadata,
  deleteContact,
  deleteMessage,
  deleteMessageRecord,
  deleteReaction,
  ensureMessagesDBReady,
  getAllChatMetadata,
  getAllContacts,
  getAllMessages,
  getChatMessageCount,
  getChatMessages,
  getChatMessagesPaginated,
  getChatMetadata,
  getChatParticipants,
  getContact,
  getFavoriteContacts,
  getLastMessagesForChats,
  getMessage,
  getMessageCount,
  getMessageRecord,
  getMessageRecordByOriginal,
  getMessagesAround,
  getOlderMessages,
  getOlderMessagesWithCursor,
  getReactionCounts,
  getReactionsForMessage,
  getRecentMessages,
  getUserCache,
  incrementUnreadCount,
  initMessagesDB,
  MESSAGE_STORES,
  pinMessage,
  resetUnreadCount,
  searchContacts,
  setUnreadCount,
  storeMessage,
  // MessageRecord operations (Sesame §4.1, RC-4)
  storeMessageRecord,
  storeMessages,
  storeReaction,
  toggleContactFavorite,
  unpinMessage,
  updateChatMetadata,
  updateChatMuteStatus,
  updateContact,
  updateMessageContent,
  updateMessageStatus,
} from './db';

// Stage 5.3.4: Attachments storage with deduplication
export type {
  CleanupResult,
  StorageInfo,
  StoredAttachment} from './attachments';
export {
  deleteAttachment,
  getAttachment,
  getStorageInfo,
  hasAttachment,
  storeAttachment,
} from './attachments';
export {
  cleanupAttachments,
  clearAttachments,
  storeAttachmentsBatch,
} from './attachments-maintenance';
