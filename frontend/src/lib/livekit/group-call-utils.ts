/**
 * Pure helpers for the unified LiveKit call UI (grid layout, duration
 * formatting, room naming, participant labels, initials).
 *
 * Reconstructed from group-call-utils.test.ts (the executable spec) and
 * the consumers (GroupCallOverlay / GroupCallContext) — the tracked final
 * was lost in the wave-4 platform wipe.
 */

import { t } from '@/i18n';

/** Ring timeout — mirrors the 1:1 call ring timeout (CallManager). */
export const GROUP_CALL_RING_TIMEOUT_MS = 60_000;

/**
 * LiveKit room name for a chat's call. MUST mirror the backend derivation
 * (routes/calls.ts): `groupcall_<chatId>`; cuid ids are [a-zA-Z0-9], which
 * is safe for LiveKit room naming.
 */
export function groupCallRoomName(chatId: string): string {
  return `groupcall_${chatId.replace(/[^a-zA-Z0-9]/g, '')}`;
}

/** Format a call duration in seconds as m:ss (grows past the hour). */
export function formatGroupCallDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

/**
 * Tailwind grid classes for the participant tile layout.
 *   0-1 → one full tile; 2 → side by side (wide); 3-4 → 2x2; 5+ → grows.
 */
export function participantGridClass(count: number): string {
  if (count <= 1) return 'grid-cols-1 grid-rows-1';
  if (count === 2) return 'grid-cols-1 sm:grid-cols-2 grid-rows-1';
  if (count <= 4) return 'grid-cols-2 grid-rows-2';
  if (count <= 6) return 'grid-cols-2 sm:grid-cols-3 grid-rows-2';
  if (count <= 9) return 'grid-cols-2 sm:grid-cols-3 sm:grid-cols-4';
  return 'grid-cols-3 sm:grid-cols-4';
}

/**
 * Human label for a participant list: up to three usernames directly,
 * then «a, b, c +N». Empty list → «никого».
 */
export function participantLabel(participants: { username: string }[]): string {
  if (participants.length === 0) return t('call.participantsNone');
  const names = participants.map((p) => p.username);
  if (names.length <= 3) return names.join(', ');
  return `${names.slice(0, 3).join(', ')} +${names.length - 3}`;
}

/**
 * Initials for an avatar fallback: first letters of the first and last
 * words (uppercased), or «?» for empty input.
 */
export function initialsOf(name: string | null | undefined): string {
  const trimmed = (name ?? '').trim();
  if (!trimmed) return '?';
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length === 1) {
    return words[0]!.slice(0, 2).toUpperCase();
  }
  const first = words[0]![0] ?? '';
  const last = words[words.length - 1]![0] ?? '';
  return `${first}${last}`.toUpperCase();
}
