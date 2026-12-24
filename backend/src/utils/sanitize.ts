/**
 * Name / title sanitization (defense-in-depth input normalization).
 *
 * SECURITY (Security audit Task 16, §5.2 + recommendation P1-1): display
 * names and group/channel titles are stored as-is on the server. React
 * escapes every render sink and the CSP blocks inline scripts, so no
 * exploitable XSS sink exists today. This module normalizes these fields
 * on INPUT as well, so a stored payload loses its "stored XSS" character
 * regardless of which renderer (current or future) touches it.
 *
 * Policy (applied uniformly to displayName, group/channel titles and
 * contact-visible free-text labels):
 *   1. Unicode NFKC normalization — collapses look-alike compatibility
 *      forms used for obfuscation and homograph attacks.
 *   2. Strip C0/C1 control characters, DEL, zero-width characters
 *      (ZWSP/ZWNJ/ZWJ/BOM) and bidi overrides (RLE/LRO/RLE/PDF) —
 *      invisible-character spoofing and terminal/log escape injection.
 *   3. Remove `<` and `>` — these names are never legitimately used as
 *      markup; dropping the angle brackets neutralizes any accidental
 *      HTML/XML context re-use (export, sharing previews, future
 *      server-rendered pages).
 *   4. Collapse internal whitespace runs and trim edges.
 *   5. Enforce a hard length cap in UTF-16 code units.
 *
 * The sanitizer is intentionally LOSSY-but-silent: a legit name never
 * contains the stripped classes, so normalizing on write is invisible to
 * honest users, while `<img src=x onerror=…>` degrades to `img src=x
 * onerror=…` (harmless text).
 */

/**
 * Characters removed from free-text names (single character class):
 * C0/DEL/C1 controls, zero-width chars (ZWSP/ZWNJ/ZWJ/BOM), bidi
 * overrides and isolates (LRE…PDI), and the angle brackets.
 */
// eslint-disable-next-line no-control-regex, no-misleading-character-class -- stripping exactly these character classes is the feature
const STRIP_RE = /[\u0000-\u001F\u007F-\u009F\u200B\u200C\u200D\uFEFF\u202A-\u202E\u2066-\u2069<>]/g;

/** Whitespace-class controls become a plain space before stripping. */
const WS_CTRL_RE = /[\t\n\v\f\r\u0085\u2028\u2029]/g;

/** Any run of whitespace collapses to a single space. */
const WS_RUN_RE = /\s+/g;

export interface SanitizeNameOptions {
  /** Hard cap in UTF-16 code units (default 100). */
  maxLength?: number;
}

/**
 * Normalize a free-text name (display name, group title, channel name).
 * Returns the sanitized value; an input that sanitizes to an empty string
 * returns '' — callers turn that into a validation error.
 */
export function sanitizeName(input: string | null | undefined, options: SanitizeNameOptions = {}): string {
  if (typeof input !== 'string' || input.length === 0) {
    return '';
  }

  const maxLength = options.maxLength ?? 100;

  const normalized = input
    .normalize('NFKC') // 1. canonical form
    .replace(WS_CTRL_RE, ' ') // tab/newline-class controls → space
    .replace(STRIP_RE, '') // 2+3. invisible chars + angle brackets
    .replace(WS_RUN_RE, ' ') // 4. collapse whitespace runs
    .trim();

  // 5. hard cap (Array.from would count code points; UTF-16 units match the
  // DB text column semantics and the API length validations).
  return maxLength > 0 && normalized.length > maxLength
    ? normalized.slice(0, maxLength)
    : normalized;
}

/** sanitizeName for a user display name (API limit is 50 today). */
export function sanitizeDisplayName(input: string | null | undefined): string {
  return sanitizeName(input, { maxLength: 50 });
}

/** sanitizeName for a group/channel title (API limit is 100 today). */
export function sanitizeGroupName(input: string | null | undefined): string {
  return sanitizeName(input, { maxLength: 100 });
}
