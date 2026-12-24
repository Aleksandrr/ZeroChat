/**
 * Image compression — browser-image-compression with canvas fallback.
 * Decomposed from lib/media/compression.ts (RULES.md §1.11); public
 * surface preserved via the compression.ts barrel.
 *
 * The library is imported LAZILY (RULES.md §10.2: "тяжёлое — лениво"):
 * at ~840 KB raw it was the single largest non-call dependency riding
 * the startup chunk, while compression itself only runs when the user
 * actually attaches a photo.
 */

import type { Options as BrowserImageCompressionOptions } from 'browser-image-compression';

type ImageCompressionFn = (
  file: File,
  options: BrowserImageCompressionOptions,
) => Promise<File>;
let imageCompressionPromise: Promise<ImageCompressionFn> | null = null;
function loadImageCompression(): Promise<ImageCompressionFn> {
  imageCompressionPromise ??= import('browser-image-compression').then((m) => m.default);
  return imageCompressionPromise;
}

/**
 * Image compression options for photo mode
 */
export interface ImageCompressionOptions {
  maxWidthOrHeight: number;
  initialQuality: number;
  fileType: string;
  useWebWorker: boolean;
  preserveExif: boolean;
}

/**
 * Default compression options for photos
 */
export const DEFAULT_PHOTO_COMPRESSION_OPTIONS: ImageCompressionOptions = {
  maxWidthOrHeight: 1024,
  initialQuality: 0.8,
  fileType: 'image/jpeg',
  useWebWorker: true,
  preserveExif: false,
};

/**
 * Load image from File
 */
function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = URL.createObjectURL(file);
  });
}

/**
 * Canvas-based image compression fallback
 * Used when browser-image-compression is unavailable
 */
export async function compressImageFallback(
  file: File,
  options: Partial<ImageCompressionOptions> = {}
): Promise<Blob> {
  const opts = { ...DEFAULT_PHOTO_COMPRESSION_OPTIONS, ...options };
  const image = await loadImage(file);

  // Calculate new dimensions
  let { width, height } = image;
  const maxDim = opts.maxWidthOrHeight;

  if (width > maxDim || height > maxDim) {
    if (width > height) {
      height = Math.round((height * maxDim) / width);
      width = maxDim;
    } else {
      width = Math.round((width * maxDim) / height);
      height = maxDim;
    }
  }

  // Create canvas
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to get canvas context');
  }

  // Draw image with white background (for JPEG)
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(image, 0, 0, width, height);

  // Revoke object URL to free memory
  URL.revokeObjectURL(image.src);

  // Convert to blob
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error('Canvas toBlob returned null'));
        }
      },
      opts.fileType,
      opts.initialQuality
    );
  });
}

/**
 * Compress image for sending as photo
 * Uses browser-image-compression with canvas fallback
 */
export async function compressImageForPhoto(
  file: File,
  options: Partial<ImageCompressionOptions> = {}
): Promise<Blob> {
  const opts = { ...DEFAULT_PHOTO_COMPRESSION_OPTIONS, ...options };

  // Skip compression for small images
  if (file.size < 100 * 1024) {
    // Less than 100KB
    const img = await loadImage(file);
    URL.revokeObjectURL(img.src);
    if (img.width <= opts.maxWidthOrHeight && img.height <= opts.maxWidthOrHeight) {
      return file;
    }
  }

  try {
    // Try using browser-image-compression library (lazy — see header)
    const imageCompression = await loadImageCompression();
    const compressedFile = await imageCompression(file, {
      maxWidthOrHeight: opts.maxWidthOrHeight,
      initialQuality: opts.initialQuality,
      fileType: opts.fileType,
      useWebWorker: opts.useWebWorker,
      preserveExif: opts.preserveExif,
    });

    return compressedFile;
  } catch (error) {
    console.warn('browser-image-compression failed, using canvas fallback:', error);
    // Fallback to canvas-based compression
    return compressImageFallback(file, opts);
  }
}

/**
 * Get image dimensions
 */
export function getImageDimensions(file: File): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(img.src);
      resolve({ width: img.width, height: img.height });
    };
    img.onerror = () => {
      URL.revokeObjectURL(img.src);
      reject(new Error('Failed to load image'));
    };
    img.src = URL.createObjectURL(file);
  });
}
