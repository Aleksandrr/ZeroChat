/**
 * Shared frontend domain types — barrel.
 *
 * Decomposed (RULES.md §1.11) from the single 816-line index.ts into
 * domain modules; this barrel preserves the stable import surface
 * (`@/types`). Wire-level WebSocket frame types live in `@/types/websocket`.
 */
export * from './api';
export * from './auth';
export * from './commands';
export * from './core';
export * from './groups';
export * from './records';
export * from './ws-events';
