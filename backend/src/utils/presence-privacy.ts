/**
 * Presence privacy (feature: privacy).
 *
 * Server-enforced flag `User.showOnlineStatus = false` must hold across
 * EVERY surface that exposes presence, not just the WS layer: REST
 * serializers (search, user profile, chat participants, group info,
 * favorites) would otherwise leak an "online" status to anyone who asks.
 *
 * Semantics (mirrors the WS `broadcastPresence` suppression):
 *   hidden user  →  indistinguishable from offline:
 *                   status forced to "offline"/"OFFLINE",
 *                   lastSeen dropped (null).
 *
 * Symmetry (hidden users don't see OTHERS' presence either) is enforced
 * separately in the WS layer (presence-handlers.ts); REST serializers
 * only filter the TARGET's flag.
 */

/**
 * Whether the target user's presence may be exposed to the current viewer.
 * `undefined` is treated as visible: call sites whose Prisma select
 * predates the flag (e.g. raw `include` without `showOnlineStatus`)
 * must NOT silently strip presence — they should add the field instead.
 */
export function presenceVisible(user: { showOnlineStatus?: boolean | null }): boolean {
  return user.showOnlineStatus !== false;
}

/**
 * Presence status safe for the viewer: the real (lowercased) status for
 * visible users, hard "offline" for hidden ones.
 */
export function visibleStatus(
  user: { status: string; showOnlineStatus?: boolean | null },
): string {
  return presenceVisible(user) ? user.status.toLowerCase() : 'offline';
}

/**
 * Last-seen timestamp safe for the viewer: the real ISO value for visible
 * users, `null` for hidden ones.
 */
export function visibleLastSeen(
  user: { lastSeen?: Date | null; showOnlineStatus?: boolean | null },
): string | null {
  return presenceVisible(user) ? user.lastSeen?.toISOString() ?? null : null;
}
