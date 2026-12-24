/**
 * Avatar data-URI validation (feature: avatar system).
 *
 * Avatars are profile metadata, not message media: the server stays a
 * streaming relay with no media storage — a tiny inlined image
 * (data:image/...;base64) lives in the existing User.avatar / Chat.avatar
 * text columns alongside displayName.
 *
 * Defense in depth (RULES.md §7.1): the validator enforces a strict
 * data-URI shape, an allow-listed MIME set, a hard size cap, canonical
 * base64, and magic-byte sniffing of the decoded blob so a renamed
 * executable / SVG-with-scripts can never be stored.
 */

/** Max length of the base64 payload (chars). 64_000 ≈ 48 KB decoded. */
export const AVATAR_MAX_BASE64_LENGTH = 64_000;

/** Allow-listed raster image MIME types (no SVG: script vector). */
const ALLOWED_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

/** data:image/png;base64,.... — strict shape, no whitespace/params. */
const DATA_URI_RE = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/;

/** Canonical base64 alphabet check + length % 4 === 0. */
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

export type AvatarValidationResult =
  | { ok: true; mime: string; dataUri: string }
  | { ok: false; reason: 'empty' | 'not-string' | 'bad-shape' | 'bad-base64' | 'too-large' | 'bad-mime' | 'magic-mismatch' };

/**
 * Sniff magic bytes of a decoded image buffer.
 * Returns the sniffed MIME type or null when the signature is unknown.
 */
function sniffImageMime(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e &&
    bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a &&
    bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  // GIF: GIF8
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return 'image/gif';
  }
  // WebP: "RIFF" .... "WEBP"
  if (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

/**
 * Validate an avatar value destined for User.avatar / Chat.avatar.
 *
 * Accepted inputs:
 *  - `null`, `undefined` or `''` → semantic "no avatar" (ok:false, reason:'empty'
 *    — callers treat it as a clear, not an error);
 *  - a strict `data:image/(png|jpeg|webp|gif);base64,...` URI within the
 *    size cap whose decoded bytes match the declared MIME magic signature.
 *
 * Everything else (external URLs, SVG, oversized payloads, corrupted
 * base64, lying MIME labels) is rejected.
 */
export function validateAvatar(value: unknown): AvatarValidationResult {
  if (value === null || value === undefined || value === '') {
    return { ok: false, reason: 'empty' };
  }
  if (typeof value !== 'string') {
    return { ok: false, reason: 'not-string' };
  }

  const match = DATA_URI_RE.exec(value);
  if (!match) {
    return { ok: false, reason: 'bad-shape' };
  }

  const mime = match[1];
  const base64 = match[2];
  if (!mime || !base64) {
    return { ok: false, reason: 'bad-shape' };
  }
  if (!ALLOWED_MIME_TYPES.has(mime)) {
    return { ok: false, reason: 'bad-mime' };
  }
  if (!BASE64_RE.test(base64) || base64.length % 4 !== 0) {
    return { ok: false, reason: 'bad-base64' };
  }
  if (base64.length > AVATAR_MAX_BASE64_LENGTH) {
    return { ok: false, reason: 'too-large' };
  }

  let decoded: Buffer;
  try {
    decoded = Buffer.from(base64, 'base64');
  } catch {
    return { ok: false, reason: 'bad-base64' };
  }

  const sniffed = sniffImageMime(new Uint8Array(decoded));
  if (sniffed !== mime) {
    return { ok: false, reason: 'magic-mismatch' };
  }

  return { ok: true, mime, dataUri: value };
}

/** Reasons that represent an actual validation failure ('empty' = clear). */
export type AvatarValidationErrorCode =
  | 'not-string'
  | 'bad-shape'
  | 'bad-base64'
  | 'too-large'
  | 'bad-mime'
  | 'magic-mismatch';

/** Human-readable (RU) error message for a failed avatar validation. */
export function avatarValidationError(reason: AvatarValidationErrorCode): string {
  switch (reason) {
    case 'too-large':
      return 'Аватар слишком большой (максимум 48 КБ после сжатия)';
    case 'bad-mime':
    case 'magic-mismatch':
      return 'Поддерживаются только изображения PNG, JPEG, WebP и GIF';
    case 'bad-base64':
    case 'bad-shape':
      return 'Некорректный формат аватара';
    default:
      return 'Некорректный аватар';
  }
}
