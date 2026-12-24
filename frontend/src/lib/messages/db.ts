/**
 * IndexedDB message store — barrel.
 *
 * Decomposed (RULES.md §1.11) from the original 3016-line module into
 * domain modules; this barrel preserves the stable import surface
 * (`@/lib/messages/db` / `./db.js`).
 */
export * from './db-chat-metadata.js';
export * from './db-commands.js';
export * from './db-contacts.js';
export * from './db-core.js';
export * from './db-folders.js';
export * from './db-messages.js';
export * from './db-messages-query.js';
export * from './db-reactions.js';
export * from './db-user-cache.js';
