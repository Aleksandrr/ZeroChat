/**
 * Avatar client-side preparation (feature: avatar system).
 *
 * Turns a picked File into a compact data-URI that satisfies the server's
 * validateAvatar contract (see backend/src/services/avatar-validation.ts):
 * a square, center-cropped WebP/JPEG (≤ AVATAR_MAX_BASE64_LENGTH base64
 * chars) or a passthrough GIF (small animations stay intact).
 *
 * User-facing messages live in the i18n dictionary (errors.avatar.*) —
 * this module emits typed error codes only.
 */

/** Mirrors backend AVATAR_MAX_BASE64_LENGTH (64 000 ≈ 48 KB decoded). */
export const AVATAR_MAX_BASE64_LENGTH = 64_000;

/** Target client budget — leave headroom under the server cap. */
const CLIENT_BUDGET = 60_000;

export interface AvatarResizeResult {
  dataUri: string;
  width: number;
  height: number;
  mime: string;
}

export type AvatarResizeErrorCode =
  | 'unsupported-type'
  | 'not-an-image'
  | 'too-large'
  | 'encode-failed';

export class AvatarResizeError extends Error {
  code: AvatarResizeErrorCode;

  constructor(code: AvatarResizeErrorCode) {
    super(`AvatarResizeError: ${code}`);
    this.name = 'AvatarResizeError';
    this.code = code;
  }
}

/** Accepted input MIME types (server allow-list minus SVG). */
const ACCEPTED_INPUT_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

/** Encode attempts: [side, quality] — walked until the budget is met. */
const ENCODE_STEPS: readonly (readonly [number, number])[] = [
  [192, 0.85],
  [192, 0.7],
  [160, 0.7],
  [128, 0.6],
  [96, 0.55],
];

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new AvatarResizeError('not-an-image'));
    img.src = src;
  });
}

function readFileAsDataUri(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new AvatarResizeError('not-an-image'));
    reader.readAsDataURL(file);
  });
}

/** Pick the preferred output MIME: WebP when actually supported. */
async function pickOutputMime(): Promise<'image/webp' | 'image/jpeg'> {
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const uri = canvas.toDataURL('image/webp');
  return uri.startsWith('data:image/webp') ? 'image/webp' : 'image/jpeg';
}

/** Draw a center-cropped square of `side` px from the source image. */
function drawSquareCrop(
  image: HTMLImageElement,
  side: number,
  outputMime: string,
  quality: number,
): string {
  const canvas = document.createElement('canvas');
  canvas.width = side;
  canvas.height = side;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new AvatarResizeError('encode-failed');
  }

  // JPEG has no alpha — paint an opaque background first.
  if (outputMime === 'image/jpeg') {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, side, side);
  }

  // Cover-crop: scale the larger dimension to `side`, center the rest.
  const scale = Math.max(side / image.width, side / image.height);
  const drawWidth = Math.round(image.width * scale);
  const drawHeight = Math.round(image.height * scale);
  const offsetX = Math.round((side - drawWidth) / 2);
  const offsetY = Math.round((side - drawHeight) / 2);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, offsetX, offsetY, drawWidth, drawHeight);

  const dataUri = canvas.toDataURL(outputMime, quality);
  if (!dataUri.startsWith(`data:${outputMime}`)) {
    throw new AvatarResizeError('encode-failed');
  }
  return dataUri;
}

/**
 * Prepare a user/group avatar File for upload.
 *
 * - GIF within the budget is passed through untouched (animations live);
 * - everything else is center-cropped to a square and re-encoded
 *   WebP → JPEG at descending sizes/qualities until it fits the budget.
 */
export async function fileToAvatarDataUri(file: File): Promise<AvatarResizeResult> {
  if (!ACCEPTED_INPUT_TYPES.has(file.type)) {
    throw new AvatarResizeError('unsupported-type');
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await loadImage(objectUrl);

    // Small GIF: keep as-is (canvas would flatten the animation).
    if (file.type === 'image/gif') {
      // Estimate base64 length: ceil(bytes / 3) * 4.
      const estimatedBase64 = Math.ceil(file.size / 3) * 4;
      if (estimatedBase64 <= CLIENT_BUDGET) {
        const dataUri = await readFileAsDataUri(file);
        return { dataUri, width: image.width, height: image.height, mime: 'image/gif' };
      }
      throw new AvatarResizeError('too-large');
    }

    const outputMime = await pickOutputMime();
    for (const [side, quality] of ENCODE_STEPS) {
      const dataUri = drawSquareCrop(image, side, outputMime, quality);
      if (dataUri.length <= CLIENT_BUDGET) {
        return { dataUri, width: side, height: side, mime: outputMime };
      }
    }

    // Even the smallest step is over budget — refuse rather than ship a
    // server-rejected payload.
    throw new AvatarResizeError('too-large');
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
