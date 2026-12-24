/**
 * WebSocket types — barrel.
 *
 * Decomposed (RULES.md §1.11) from the original 923-line module into
 * domain modules under ws/types/; this barrel preserves the stable
 * `import ... from '../types.js'` surface for every consumer.
 */
export * from './types/base.js';
export * from './types/calls.js';
export * from './types/messaging.js';
export * from './types/sync.js';
export * from './types/groups.js';
export * from './types/commands.js';
