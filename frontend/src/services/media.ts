/**
 * Media streaming API client (audit rec. P1-2).
 *
 * Uploads/downloads raw octet-stream bodies against /api/media — no base64
 * inflation, no JSON envelope. Auth follows the app-wide convention:
 * Bearer access token + `credentials: include` for cookies.
 *
 * SECURITY: this module never sees plaintext or keys — it moves opaque
 * encrypted blobs. Key handling lives in lib/media/media-crypto.ts and the
 * message JSON inside the Signal envelope.
 */

import { getAccessToken } from '@/services/auth/tokens';

const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001/api';

export interface MediaUploadResult {
  mediaId: string;
  size: number;
  sha256: string;
}

export class MediaError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(message: string, code: string, status: number) {
    super(message);
    this.name = 'MediaError';
    this.code = code;
    this.status = status;
  }
}

async function authHeaders(extra: Record<string, string> = {}): Promise<Record<string, string>> {
  const token = getAccessToken();
  const headers: Record<string, string> = { ...extra };
  if (token) {
    headers['authorization'] = `Bearer ${token}`;
  }
  return headers;
}

/**
 * Stream an encrypted blob to the server.
 *
 * Passing the Blob as the fetch body lets the browser stream it without
 * reading the whole file into a JS string (fetch sends it chunked /
 * with Content-Length). The declared size and optional sha256 let the
 * server enforce caps and integrity while streaming.
 */
export async function uploadMedia(
  blob: Blob,
  options: { sha256?: string; mimeType?: string } = {}
): Promise<MediaUploadResult> {
  const headers = await authHeaders({
    'content-type': 'application/octet-stream',
    'x-media-size': String(blob.size),
  });
  if (options.sha256) {
    headers['x-media-sha256'] = options.sha256;
  }
  if (options.mimeType) {
    headers['x-media-type'] = options.mimeType;
  }

  const response = await fetch(`${API_BASE_URL}/media`, {
    method: 'POST',
    headers,
    body: blob,
    credentials: 'include',
  });

  if (!response.ok) {
    const code = response.headers.get('x-ratelimit-remaining') === '0' ? 'MEDIA_RATE_LIMIT' : 'MEDIA_UPLOAD_FAILED';
    let apiCode = code;
    let message = `Media upload failed (${response.status})`;
    try {
      const body = (await response.json()) as { code?: string; message?: string };
      apiCode = body.code ?? code;
      message = body.message ?? message;
    } catch {
      // non-JSON error body — keep defaults
    }
    throw new MediaError(message, apiCode, response.status);
  }

  const body = (await response.json()) as { data?: MediaUploadResult };
  if (!body.data?.mediaId) {
    throw new MediaError('Invalid media upload response', 'MEDIA_INVALID_RESPONSE', 500);
  }
  return body.data;
}

/**
 * Download a media object's ciphertext. Returns the raw ArrayBuffer —
 * decryption is the caller's job (see media-resolver).
 */
export async function downloadMedia(mediaId: string): Promise<ArrayBuffer> {
  const headers = await authHeaders();
  const response = await fetch(`${API_BASE_URL}/media/${encodeURIComponent(mediaId)}`, {
    method: 'GET',
    headers,
    credentials: 'include',
  });

  if (!response.ok) {
    let message = `Media download failed (${response.status})`;
    try {
      const body = (await response.json()) as { message?: string };
      message = body.message ?? message;
    } catch {
      // binary/stream error body — keep default message
    }
    throw new MediaError(message, 'MEDIA_DOWNLOAD_FAILED', response.status);
  }

  return response.arrayBuffer();
}
