/**
 * Media Relay — delivery tracking + TTL sweeper (owner directive
 * 2026-09-19: the server is a transit relay, NOT permanent storage).
 *
 *   recordMediaDelivery() — every successful GET records (media, device);
 *     when the LAST active device of every current chat participant has
 *     its copy, the blob (row + file) is dropped immediately.
 *   sweepExpiredMedia()  — the TTL backstop: linked blobs expire after
 *     MEDIA_TTL_DAYS (30 by default, Signal-style), never-sent uploads
 *     after MEDIA_UNLINKED_TTL_HOURS (24); orphaned *.tmp streams too.
 *   start/stopMediaRelaySweeper() — hourly background loop (boot + stop
 *     in server.ts graceful shutdown).
 *
 * Device identity comes from the JWT deviceId claim (present in every
 * access token since the multi-device auth line). See services/media.ts
 * for the upload/download/link half of the relay.
 */

import { readdir, rm, stat } from 'fs/promises';
import { join } from 'path';

import { prisma } from '../prisma/client.js';
import { MEDIA_ROOT, removeMediaObject } from './media.js';

/** Relay TTL: how long a LINKED blob (referenced by a sent message) stays
 *  available for devices that have not fetched it yet. Signal-style 30d. */
const MEDIA_TTL_DAYS = clampNumber(process.env['MEDIA_TTL_DAYS'], 30, 1, 3650);

/** Relay TTL for UNLINKED blobs (uploaded but the message was never sent):
 *  24h — an abandoned upload should not occupy the relay at all. */
const MEDIA_UNLINKED_TTL_HOURS = clampNumber(process.env['MEDIA_UNLINKED_TTL_HOURS'], 24, 1, 720);

/** How often the background sweeper runs (default: hourly). */
const MEDIA_SWEEP_INTERVAL_MS = clampNumber(process.env['MEDIA_SWEEP_INTERVAL_MS'], 60 * 60 * 1000, 60 * 1000, 24 * 60 * 60 * 1000);

function clampNumber(raw: string | undefined, fallback: number, min: number, max: number): number {
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export const MEDIA_RELAY_TTL = {
  linkedMs: MEDIA_TTL_DAYS * 24 * 60 * 60 * 1000,
  unlinkedMs: MEDIA_UNLINKED_TTL_HOURS * 60 * 60 * 1000,
  sweepIntervalMs: MEDIA_SWEEP_INTERVAL_MS,
} as const;

// ==================== Relay delivery tracking ====================

/**
 * Is the blob fully delivered? True when every ACTIVE device of every
 * CURRENT participant of the linked chat has a delivery record — or when
 * the chat has no active devices left at all (nobody can ever fetch it).
 *
 * Design notes:
 * - Devices registered AFTER the media was sent also count (they may sync
 *   history later) — errs on the side of availability; the TTL is the
 *   backstop that keeps the relay bounded.
 * - Deactivated devices do not block deletion.
 */
async function isFullyDelivered(mediaId: string, chatId: string): Promise<boolean> {
  // GV2: PENDING members receive no media.
  const participants = await prisma.chatUser.findMany({
    where: { chatId, status: 'ACTIVE' },
    select: { userId: true },
  });
  const userIds = [...new Set(participants.map((p) => p.userId))];
  if (userIds.length === 0) return true;

  const devices = await prisma.device.findMany({
    where: { userId: { in: userIds }, isActive: true },
    select: { deviceId: true },
  });
  const requiredDeviceIds = [...new Set(devices.map((d) => d.deviceId))];
  if (requiredDeviceIds.length === 0) return true;

  const delivered = await prisma.mediaDelivery.count({
    where: { mediaId, deviceId: { in: requiredDeviceIds } },
  });
  return delivered >= requiredDeviceIds.length;
}

/**
 * Record a completed GET (one device got its copy) and drop the blob the
 * moment the last required device is served. Called from the media route
 * on response 'finish' — a partial/aborted stream never reaches it.
 *
 * Best-effort: failures are logged, never propagated to the client (the
 * download itself already succeeded).
 */
export async function recordMediaDelivery(
  mediaId: string,
  userId: string,
  deviceId: string,
): Promise<void> {
  try {
    const row = await prisma.mediaObject.findUnique({
      where: { id: mediaId },
      select: { id: true, chatId: true, storageKey: true },
    });
    if (!row) return; // already swept — nothing to track

    await prisma.mediaDelivery.upsert({
      where: { mediaId_deviceId: { mediaId, deviceId } },
      create: { mediaId, userId, deviceId },
      update: { at: new Date(), userId },
    });

    if (row.chatId !== null && (await isFullyDelivered(mediaId, row.chatId))) {
      await removeMediaObject(row);
    }
  } catch (error) {
    console.warn('[media-relay] delivery tracking failed:', (error as Error).message);
  }
}

// ==================== TTL sweeper ====================

export interface MediaSweepResult {
  /** Linked blobs past MEDIA_TTL_DAYS. */
  expired: number;
  /** Never-sent (unlinked) blobs past MEDIA_UNLINKED_TTL_HOURS. */
  unlinked: number;
  /** Orphaned *.tmp uploads (crashed streams). */
  tmp: number;
  errors: number;
}

/**
 * Drop everything the relay no longer owes anybody: expired linked blobs,
 * abandoned unlinked uploads and stale tmp files. Idempotent; safe to run
 * concurrently with uploads/downloads.
 */
export async function sweepExpiredMedia(): Promise<MediaSweepResult> {
  const now = Date.now();
  const linkedCutoff = new Date(now - MEDIA_RELAY_TTL.linkedMs);
  const unlinkedCutoff = new Date(now - MEDIA_RELAY_TTL.unlinkedMs);
  const result: MediaSweepResult = { expired: 0, unlinked: 0, tmp: 0, errors: 0 };

  const expiredRows = await prisma.mediaObject.findMany({
    where: { chatId: { not: null }, createdAt: { lt: linkedCutoff } },
    select: { id: true, storageKey: true },
  });
  const unlinkedRows = await prisma.mediaObject.findMany({
    where: { chatId: null, createdAt: { lt: unlinkedCutoff } },
    select: { id: true, storageKey: true },
  });

  for (const row of [...expiredRows, ...unlinkedRows]) {
    try {
      await removeMediaObject(row);
      if (unlinkedRows.includes(row)) result.unlinked += 1;
      else result.expired += 1;
    } catch {
      result.errors += 1;
    }
  }

  // Orphaned tmp uploads (row was never created — e.g. server crash
  // mid-stream). Anything *.tmp older than the unlinked TTL goes.
  try {
    const entries = await readdir(MEDIA_ROOT);
    for (const name of entries) {
      if (!name.endsWith('.tmp')) continue;
      try {
        const filePath = join(MEDIA_ROOT, name);
        const fileStat = await stat(filePath);
        if (fileStat.mtimeMs < unlinkedCutoff.getTime()) {
          await rm(filePath, { force: true });
          result.tmp += 1;
        }
      } catch {
        // raced away — ignore
      }
    }
  } catch {
    // MEDIA_ROOT missing — nothing to sweep
  }

  return result;
}

let sweepTimer: ReturnType<typeof setInterval> | null = null;

/** Boot the background relay sweeper (hourly by default). Idempotent. */
export function startMediaRelaySweeper(): void {
  if (sweepTimer) return;
  sweepTimer = setInterval(() => {
    void sweepExpiredMedia().then((r) => {
      if (r.expired + r.unlinked + r.tmp + r.errors > 0) {
        console.info(
          `[media-relay] sweep: ${r.expired} expired, ${r.unlinked} unlinked, ${r.tmp} tmp, ${r.errors} errors`,
        );
      }
    });
  }, MEDIA_RELAY_TTL.sweepIntervalMs);
  sweepTimer.unref();
}

/** Stop the sweeper (graceful shutdown). */
export function stopMediaRelaySweeper(): void {
  if (sweepTimer) {
    clearInterval(sweepTimer);
    sweepTimer = null;
  }
}
