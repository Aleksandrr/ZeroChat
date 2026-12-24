/**
 * ChatError — typed error for the chat REST client.
 * Decomposed from services/chat.ts (RULES.md §1.11); re-exported from
 * chat.ts for the stable import surface.
 */

// ==================== Custom Errors ====================

export class ChatError extends Error {
  constructor(
    message: string,
    public code: string,
    public statusCode?: number
  ) {
    super(message);
    this.name = 'ChatError';
  }
}

