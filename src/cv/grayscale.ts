import type { RawImage } from './types';

/** Area-average downscale preserving aspect ratio when max(width, height) > maxEdge. */
export function downscaleImage(image: RawImage, maxEdge: number): RawImage {
  const longest = Math.max(image.width, image.height);
  if (longest <= maxEdge) {
    return image;
  }
  const scale = maxEdge / longest;
  const outW = Math.max(1, Math.round(image.width * scale));
  const outH = Math.max(1, Math.round(image.height * scale));
  const out = new Uint8ClampedArray(outW * outH * 4);
  const src = image.data;
  const xRatio = image.width / outW;
  const yRatio = image.height / outH;

  for (let y = 0; y < outH; y++) {
    const sy0 = Math.floor(y * yRatio);
    const sy1 = Math.min(image.height, Math.max(sy0 + 1, Math.ceil((y + 1) * yRatio)));
    for (let x = 0; x < outW; x++) {
      const sx0 = Math.floor(x * xRatio);
      const sx1 = Math.min(image.width, Math.max(sx0 + 1, Math.ceil((x + 1) * xRatio)));
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let count = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        const rowOffset = sy * image.width;
        for (let sx = sx0; sx < sx1; sx++) {
          const idx = (rowOffset + sx) * 4;
          r += src[idx];
          g += src[idx + 1];
          b += src[idx + 2];
          a += src[idx + 3];
          count++;
        }
      }
      const outIdx = (y * outW + x) * 4;
      out[outIdx] = Math.round(r / count);
      out[outIdx + 1] = Math.round(g / count);
      out[outIdx + 2] = Math.round(b / count);
      out[outIdx + 3] = Math.round(a / count);
    }
  }

  return { width: outW, height: outH, data: out };
}

/** Rec. 709 luminance conversion. */
export function rgbaToGrayscale(image: RawImage): Uint8Array {
  const { width, height, data } = image;
  const gray = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    gray[i] = Math.round(0.2126 * data[p] + 0.7152 * data[p + 1] + 0.0722 * data[p + 2]);
  }
  return gray;
}

/**
 * Builds a (width + 1) x (height + 1) summed-area table for O(1) rectangular sum queries.
 */
export function buildIntegralImage(
  channel: Uint8Array,
  width: number,
  height: number,
): Float64Array {
  const stride = width + 1;
  const integral = new Float64Array(stride * (height + 1));
  for (let y = 0; y < height; y++) {
    let rowSum = 0;
    const srcRow = y * width;
    const dstRow = (y + 1) * stride;
    const prevRow = y * stride;
    for (let x = 0; x < width; x++) {
      rowSum += channel[srcRow + x];
      integral[dstRow + x + 1] = integral[prevRow + x + 1] + rowSum;
    }
  }
  return integral;
}

/** Inclusive rectangle [x0..x1] x [y0..y1] sum from a summed-area table built by buildIntegralImage. */
export function queryIntegralSum(
  integral: Float64Array,
  width: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): number {
  const stride = width + 1;
  const a = y0 * stride + x0;
  const b = y0 * stride + (x1 + 1);
  const c = (y1 + 1) * stride + x0;
  const d = (y1 + 1) * stride + (x1 + 1);
  return integral[d] - integral[b] - integral[c] + integral[a];
}
