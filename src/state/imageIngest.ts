import { MAX_PREVIEW_EDGE, MAX_SOURCE_EDGE, MAX_UPLOAD_BYTES, type RawImage } from '../cv/types';

export interface IngestedPageSource {
  sourceBlob: Blob;
  sourceWidth: number;
  sourceHeight: number;
  previewSourceBlob: Blob;
  previewRaw: RawImage;
}

export interface IngestBatchResult {
  imported: IngestedPageSource[];
  errors: string[];
}

export type ImageDecoderFn = (file: File) => Promise<IngestedPageSource>;

const SUPPORTED_MIME_SET = new Set(['image/jpeg', 'image/png', 'image/webp']);
const SUPPORTED_EXT_RE = /\.(jpe?g|png|webp)$/i;

/** Validates file size (<=30 MB) and format (JPG, PNG, WebP), returning an actionable error or null. */
export function validateUploadFile(file: File): string | null {
  if (file.size > MAX_UPLOAD_BYTES) {
    return `${file.name} is over 30 MB. Resize it or capture directly with the camera.`;
  }
  const hasSupportedMime = file.type ? SUPPORTED_MIME_SET.has(file.type.toLowerCase()) : false;
  const hasSupportedExt = SUPPORTED_EXT_RE.test(file.name);
  if (!hasSupportedMime && !hasSupportedExt) {
    return `Could not open ${file.name}. Export or upload as JPG, PNG, or WebP.`;
  }
  return null;
}

function getCanvas2dContext(
  canvas: HTMLCanvasElement,
  willReadFrequently = false,
): CanvasRenderingContext2D {
  const ctx = canvas.getContext('2d', willReadFrequently ? { willReadFrequently: true } : undefined);
  if (!ctx) throw new Error('Canvas 2D context unavailable');
  return ctx;
}

function drawResizedCanvas(
  source: CanvasImageSource,
  srcW: number,
  srcH: number,
  maxEdge: number,
): HTMLCanvasElement {
  const longest = Math.max(srcW, srcH);
  const scale = longest > maxEdge ? maxEdge / longest : 1;
  const width = Math.max(1, Math.round(srcW * scale));
  const height = Math.max(1, Math.round(srcH * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = getCanvas2dContext(canvas, true);
  ctx.drawImage(source, 0, 0, width, height);
  return canvas;
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mime: 'image/jpeg' | 'image/png',
  quality: number,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) reject(new Error('Failed to encode image canvas'));
        else resolve(blob);
      },
      mime,
      quality,
    );
  });
}

async function withDecodedSource<T>(
  blob: Blob,
  respectExif: boolean,
  fn: (source: CanvasImageSource, width: number, height: number) => Promise<T> | T,
): Promise<T> {
  let bitmap: ImageBitmap | null = null;
  let fallbackUrl: string | null = null;

  try {
    if (typeof createImageBitmap === 'function') {
      if (respectExif) {
        try {
          bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
        } catch {
          bitmap = await createImageBitmap(blob);
        }
      } else {
        bitmap = await createImageBitmap(blob);
      }
      return await fn(bitmap, bitmap.width, bitmap.height);
    }

    fallbackUrl = URL.createObjectURL(blob);
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image decode failed'));
      el.src = fallbackUrl!;
    });
    return await fn(img, img.naturalWidth, img.naturalHeight);
  } finally {
    bitmap?.close();
    if (fallbackUrl && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(fallbackUrl);
    }
  }
}

async function decodeWithBrowser(file: File): Promise<IngestedPageSource> {
  return withDecodedSource(file, true, async (source, srcW, srcH) => {
    const sourceCanvas = drawResizedCanvas(source, srcW, srcH, MAX_SOURCE_EDGE);
    const previewCanvas = drawResizedCanvas(source, srcW, srcH, MAX_PREVIEW_EDGE);
    const previewCtx = getCanvas2dContext(previewCanvas, true);
    const imgData = previewCtx.getImageData(0, 0, previewCanvas.width, previewCanvas.height);

    const [sourceBlob, previewSourceBlob] = await Promise.all([
      canvasToBlob(sourceCanvas, 'image/jpeg', 0.94),
      canvasToBlob(previewCanvas, 'image/jpeg', 0.9),
    ]);

    return {
      sourceBlob,
      sourceWidth: sourceCanvas.width,
      sourceHeight: sourceCanvas.height,
      previewSourceBlob,
      previewRaw: {
        width: imgData.width,
        height: imgData.height,
        data: imgData.data,
      },
    };
  });
}

/** Validates and decodes a batch of uploaded image files, isolating per-file errors. */
export async function ingestImageFiles(
  files: File[],
  decoder: ImageDecoderFn = decodeWithBrowser,
): Promise<IngestBatchResult> {
  const imported: IngestedPageSource[] = [];
  const errors: string[] = [];

  for (const file of files) {
    const validationErr = validateUploadFile(file);
    if (validationErr) {
      errors.push(validationErr);
      continue;
    }
    try {
      const decoded = await decoder(file);
      imported.push(decoded);
    } catch {
      errors.push(`Could not open ${file.name}. Export or upload as JPG, PNG, or WebP.`);
    }
  }

  return { imported, errors };
}

/** Decodes an image Blob into raw RGBA pixel data. */
export async function blobToRawImage(blob: Blob): Promise<RawImage> {
  return withDecodedSource(blob, false, (source, w, h) => {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = getCanvas2dContext(canvas, true);
    ctx.drawImage(source, 0, 0);
    const data = ctx.getImageData(0, 0, w, h);
    return { width: w, height: h, data: data.data };
  });
}

/** Encodes raw RGBA pixel data into a compressed JPEG or PNG Blob. */
export async function rawImageToBlob(
  image: RawImage,
  mime: 'image/jpeg' | 'image/png' = 'image/jpeg',
  quality = 0.88,
): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = getCanvas2dContext(canvas);
  const imgData = new ImageData(new Uint8ClampedArray(image.data), image.width, image.height);
  ctx.putImageData(imgData, 0, 0);
  return canvasToBlob(canvas, mime, quality);
}
