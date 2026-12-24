/**
 * Signal Protocol facade — barrel.
 *
 * Decomposed (RULES.md §1.11) from the original 2600-line module into
 * runtime / protocol / group-ops / identity / standalone / init /
 * group / crypto / skdm / keys modules; this barrel preserves the
 * stable `@/lib/signal` import surface.
 */
export * from './pop';
export * from './signal-crypto';
export * from './signal-group';
export * from './signal-group-ops';
export * from './signal-identity';
export * from './signal-init';
export * from './signal-keys';
export * from './signal-protocol';
export * from './signal-runtime';
export * from './signal-skdm';
export * from './signal-standalone';
export * from './types';
