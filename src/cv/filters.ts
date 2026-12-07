import { buildIntegralImage, queryIntegralSum, rgbaToGrayscale } from './grayscale';
import type { FilterSettings, RawImage } from './types';

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function buildAdjustmentLut(brightness: number, contrast: number): Uint8Array {
  const lut = new Uint8Array(256);
  const bOffset = (brightness / 50) * 64;
  const cFactor = contrast >= 0 ? 1 + (contrast / 50) * 1.2 : 1 + (contrast / 50) * 0.65;
  for (let i = 0; i < 256; i++) {
    const adjusted = (i - 128) * cFactor + 128 + bOffset;
    lut[i] = clampByte(adjusted);
  }
  return lut;
}

function applyGrayscalePreset(image: RawImage): Uint8ClampedArray {
  const gray = rgbaToGrayscale(image);
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;

  const total = gray.length;
  let low = 0;
  let high = 255;
  let acc = 0;
  for (let i = 0; i < 256; i++) {
    acc += hist[i];
    if (acc >= total * 0.01) {
      low = i;
      break;
    }
  }
  acc = 0;
  for (let i = 255; i >= 0; i--) {
    acc += hist[i];
    if (acc >= total * 0.01) {
      high = i;
      break;
    }
  }

  const span = high - low;
  const out = new Uint8ClampedArray(image.data.length);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    const val = span > 16 ? clampByte(((gray[i] - low) / span) * 255) : gray[i];
    out[p] = val;
    out[p + 1] = val;
    out[p + 2] = val;
    out[p + 3] = 255;
  }
  return out;
}

function applyMagicColorPreset(image: RawImage): Uint8ClampedArray {
  const { width, height, data } = image;
  const count = width * height;
  const chR = new Uint8Array(count);
  const chG = new Uint8Array(count);
  const chB = new Uint8Array(count);
  for (let i = 0, p = 0; i < count; i++, p += 4) {
    chR[i] = data[p];
    chG[i] = data[p + 1];
    chB[i] = data[p + 2];
  }

  const intR = buildIntegralImage(chR, width, height);
  const intG = buildIntegralImage(chG, width, height);
  const intB = buildIntegralImage(chB, width, height);
  const radius = Math.max(15, Math.min(65, Math.round(Math.min(width, height) * 0.045)));
  const out = new Uint8ClampedArray(data.length);

  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(height - 1, y + radius);
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width - 1, x + radius);
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);

      const bgR = Math.max(32, queryIntegralSum(intR, width, x0, y0, x1, y1) / area);
      const bgG = Math.max(32, queryIntegralSum(intG, width, x0, y0, x1, y1) / area);
      const bgB = Math.max(32, queryIntegralSum(intB, width, x0, y0, x1, y1) / area);

      const i = y * width + x;
      let r = Math.min(255, (chR[i] / bgR) * 246);
      let g = Math.min(255, (chG[i] / bgG) * 246);
      let b = Math.min(255, (chB[i] / bgB) * 246);

      // Mild contrast stretch + 12% saturation boost on non-neutral ink
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      r = (r - 128) * 1.12 + 128;
      g = (g - 128) * 1.12 + 128;
      b = (b - 128) * 1.12 + 128;
      r = luma + (r - luma) * 1.12;
      g = luma + (g - luma) * 1.12;
      b = luma + (b - luma) * 1.12;

      const p = i * 4;
      out[p] = clampByte(r);
      out[p + 1] = clampByte(g);
      out[p + 2] = clampByte(b);
      out[p + 3] = 255;
    }
  }
  return out;
}

function applyBwPreset(image: RawImage): Uint8ClampedArray {
  const { width, height, data } = image;
  const gray = rgbaToGrayscale(image);
  const integral = buildIntegralImage(gray, width, height);
  const radius = Math.max(11, Math.min(35, Math.round(Math.min(width, height) * 0.025)));
  const out = new Uint8ClampedArray(data.length);

  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(height - 1, y + radius);
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width - 1, x + radius);
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);
      const localMean = queryIntegralSum(integral, width, x0, y0, x1, y1) / area;
      const threshold = localMean * 0.88;

      const i = y * width + x;
      const diff = gray[i] - threshold;
      let val: number;
      if (diff <= -10) val = 14;
      else if (diff >= 10) val = 255;
      else val = clampByte(14 + ((diff + 10) / 20) * (255 - 14));

      const p = i * 4;
      out[p] = val;
      out[p + 1] = val;
      out[p + 2] = val;
      out[p + 3] = 255;
    }
  }
  return out;
}

/** Applies a document enhancement preset (`original`, `magic`, `grayscale`, `bw`) and brightness/contrast LUT. */
export function applyFilter(image: RawImage, settings: FilterSettings): RawImage {
  let out: Uint8ClampedArray;
  switch (settings.preset) {
    case 'grayscale':
      out = applyGrayscalePreset(image);
      break;
    case 'magic':
      out = applyMagicColorPreset(image);
      break;
    case 'bw':
      out = applyBwPreset(image);
      break;
    case 'original':
    default:
      out = new Uint8ClampedArray(image.data);
      break;
  }

  if (settings.brightness !== 0 || settings.contrast !== 0) {
    const lut = buildAdjustmentLut(settings.brightness, settings.contrast);
    for (let p = 0; p < out.length; p += 4) {
      out[p] = lut[out[p]];
      out[p + 1] = lut[out[p + 1]];
      out[p + 2] = lut[out[p + 2]];
    }
  }

  return { width: image.width, height: image.height, data: out };
}
