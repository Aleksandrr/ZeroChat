/**
 * Attachment send pipeline (audit rec. P1-2).
 *
 * Decides, per attachment, whether it travels INLINE (base64 inside the
 * Signal-encrypted JSON — classic path) or STREAMED (AES-GCM blob via
 * POST /api/media, referenced by mediaId inside the same JSON).
 *
 * Two guards drive the decision:
 *
 *   1. Per-file threshold (INLINE_THRESHOLD): files above it always
 *      stream — they are exactly the memory-amplitude problem the audit
 *      flagged (a 100 MB inline file ≈ 140 MB WS frame + 2-3x JSON.parse
 *      amplitude). The server now caps WS frames at 25 MB.
 *
 *   2. Frame budget with fan-out: a 1:1 message sends ONE ciphertext copy
 *      per target device inside a single multi_message frame; a favorites
 *      message does the same for the user's other devices. Inline bytes
 *      are therefore multiplied by the device count — the pipeline
 *      converts the largest inline files to streaming (largest-first)
 *      until the estimated wire size fits the budget.
 */

import { encryptForMediaUpload } from '@/lib/media/media-crypto';
import { cacheLocalMedia } from '@/lib/media/media-resolver';
import { uploadMedia } from '@/services/media';
import type { Attachment } from '@/types';
import type { WSAttachment } from '@/types/websocket';

/** Files above this compressed size always stream (5 MB). */
export const INLINE_THRESHOLD_BYTES = 5 * 1024 * 1024;

/**
 * Total inline wire budget per multi_message frame, before the 25 MB
 * server-side WS frame cap (20 MB leaves headroom for the JSON envelope,
 * base64 inflation and per-device copies).
 */
export const FRAME_BUDGET_BYTES = 20 * 1024 * 1024;

/** base64 + JSON + envelope inflation estimate. */
const WIRE_INFLATION = 1.4;

export interface PipelineEntry extends Attachment {
  /** The processed plaintext blob — kept for streaming conversion and the
   *  local echo cache; dropped once the entry is finalized. */
  blob?: Blob | undefined;
}

/** Simple per-file pre-check (before device lists are known). */
export function shouldStreamBySize(compressedSize: number): boolean {
  return compressedSize > INLINE_THRESHOLD_BYTES;
}

/**
 * Convert an entry to the streamed channel: encrypt, upload, cache the
 * plaintext locally for instant echo, strip the inline data.
 */
export async function streamAttachmentEntry(entry: PipelineEntry): Promise<void> {
  if (!entry.blob) {
    throw new Error(`[attachment-pipeline] No blob for streamed attachment ${entry.id}`);
  }

  const encrypted = await encryptForMediaUpload(entry.blob);
  const uploaded = await uploadMedia(encrypted.blob, {
    sha256: encrypted.sha256,
    mimeType: entry.mimeType,
  });

  entry.mediaId = uploaded.mediaId;
  entry.mediaKey = encrypted.keyMaterial.key;
  entry.mediaIv = encrypted.keyMaterial.iv;
  delete entry.data; // ciphertext is on the server now
  cacheLocalMedia(uploaded.mediaId, entry.blob);
  entry.blob = undefined;
}

/**
 * Fan-out-aware budget enforcement: converts entries (largest-first) to
 * streaming until `inlineBytes × multiplier × inflation` fits the frame
 * budget. Already-streamed entries are skipped.
 *
 * @param multiplier number of ciphertext copies that will share one WS
 *                   frame (1 for groups — single sender-key ciphertext;
 *                   device count for 1:1/favorites multi-device fan-out).
 */
export async function enforceFrameBudget(
  entries: PipelineEntry[],
  multiplier: number
): Promise<void> {
  const effectiveMultiplier = Math.max(1, multiplier);
  const inlineBytes = () =>
    entries.reduce((sum, e) => (e.mediaId ? sum : sum + e.size), 0);

  let guard = 0;
  while (
    inlineBytes() * effectiveMultiplier * WIRE_INFLATION > FRAME_BUDGET_BYTES &&
    guard < entries.length
  ) {
    // Largest inline entry first — the best size-reduction per upload.
    const candidate = entries
      .filter((e) => !e.mediaId && e.blob)
      .sort((a, b) => b.size - a.size)[0];
    if (!candidate) break; // nothing convertible left
    await streamAttachmentEntry(candidate);
    guard++;
  }
}

/**
 * Server-visible envelope for streamed entries: metadata only — the
 * AES key/IV NEVER appear here (backend links mediaId → chat).
 * `voice` maps to `audio` in the envelope's legacy type union.
 */
export function buildEnvelopeAttachments(entries: PipelineEntry[]): WSAttachment[] {
  return entries
    .filter((e) => e.mediaId)
    .map((e): WSAttachment => ({
      id: e.id,
      type: (e.type === 'voice' ? 'audio' : e.type) as WSAttachment['type'],
      size: e.size,
      mimeType: e.mimeType,
      mediaId: e.mediaId as string,
    }));
}

/**
 * The JSON placed INSIDE the Signal envelope: inline entries carry their
 * base64 data, streamed entries carry mediaId + key/IV.
 */
export function buildEncryptedContentAttachments(
  entries: PipelineEntry[]
): Attachment[] {
  return entries.map((e) => {
    const copy: Attachment = {
      id: e.id,
      type: e.type,
      fileName: e.fileName,
      size: e.size,
      mimeType: e.mimeType,
      contentHash: e.contentHash,
    };
    if (e.mediaId) {
      copy.mediaId = e.mediaId;
      copy.mediaKey = e.mediaKey;
      copy.mediaIv = e.mediaIv;
    } else if (e.data) {
      copy.data = e.data;
    }
    return copy;
  });
}

/** Attachments persisted to IndexedDB for the sender's local echo. */
export function buildStoredAttachments(
  entries: PipelineEntry[]
): Attachment[] {
  return buildEncryptedContentAttachments(entries);
}
