import { downscaleImage } from './grayscale';
import type { RawImage } from './types';

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

/** O(n) 1D sliding-window maximum using a monotonic deque. */
function slidingMax1D(
  src: Uint8Array,
  dst: Uint8Array,
  offset: number,
  length: number,
  stride: number,
  radius: number,
  deque: Int32Array,
): void {
  let head = 0;
  let tail = 0;
  const initEnd = Math.min(length - 1, radius);
  for (let i = 0; i <= initEnd; i++) {
    const val = src[offset + i * stride];
    while (tail > head && src[offset + deque[tail - 1] * stride] <= val) tail--;
    deque[tail++] = i;
  }

  for (let i = 0; i < length; i++) {
    const left = i - radius;
    while (head < tail && deque[head] < left) head++;
    dst[offset + i * stride] = src[offset + deque[head] * stride];

    const nextRight = i + radius + 1;
    if (nextRight < length) {
      const val = src[offset + nextRight * stride];
      while (tail > head && src[offset + deque[tail - 1] * stride] <= val) tail--;
      deque[tail++] = nextRight;
    }
  }
}

function dilateChannelSeparable(
  ch: Uint8Array,
  width: number,
  height: number,
  radius: number,
): Uint8Array {
  const temp = new Uint8Array(width * height);
  const out = new Uint8Array(width * height);
  const deque = new Int32Array(Math.max(width, height));

  for (let y = 0; y < height; y++) {
    slidingMax1D(ch, temp, y * width, width, 1, radius, deque);
  }
  for (let x = 0; x < width; x++) {
    slidingMax1D(temp, out, x, height, width, radius, deque);
  }
  return out;
}

function boxBlurChannelSeparable(
  ch: Uint8Array,
  width: number,
  height: number,
  radius: number,
): Uint8Array {
  const temp = new Uint8Array(width * height);
  const out = new Uint8Array(width * height);
  const prefix = new Float64Array(Math.max(width, height) + 1);

  for (let y = 0; y < height; y++) {
    const row = y * width;
    prefix[0] = 0;
    for (let x = 0; x < width; x++) prefix[x + 1] = prefix[x] + ch[row + x];
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width - 1, x + radius);
      temp[row + x] = Math.round((prefix[x1 + 1] - prefix[x0]) / (x1 - x0 + 1));
    }
  }

  for (let x = 0; x < width; x++) {
    prefix[0] = 0;
    for (let y = 0; y < height; y++) prefix[y + 1] = prefix[y] + temp[y * width + x];
    for (let y = 0; y < height; y++) {
      const y0 = Math.max(0, y - radius);
      const y1 = Math.min(height - 1, y + radius);
      out[y * width + x] = Math.round((prefix[y1 + 1] - prefix[y0]) / (y1 - y0 + 1));
    }
  }
  return out;
}

/**
 * Estimates per-pixel RGB paper surface illumination (3 bytes/pixel) by running
 * separable dilation + box blur on a 4x-downscaled copy and bilinearly upsampling.
 */
export function estimatePaperEnvelope(image: RawImage): Uint8Array {
  const targetEdge = Math.max(32, Math.min(600, Math.round(Math.max(image.width, image.height) / 4)));
  const small = downscaleImage(image, targetEdge);
  const sw = small.width;
  const sh = small.height;
  const scount = sw * sh;

  const rCh = new Uint8Array(scount);
  const gCh = new Uint8Array(scount);
  const bCh = new Uint8Array(scount);
  for (let i = 0, p = 0; i < scount; i++, p += 4) {
    rCh[i] = small.data[p];
    gCh[i] = small.data[p + 1];
    bCh[i] = small.data[p + 2];
  }

  const rMax = Math.max(5, Math.min(18, Math.round(Math.min(sw, sh) * 0.025)));
  const rBlur = Math.max(4, Math.round(rMax * 0.9));

  const envR = boxBlurChannelSeparable(dilateChannelSeparable(rCh, sw, sh, rMax), sw, sh, rBlur);
  const envG = boxBlurChannelSeparable(dilateChannelSeparable(gCh, sw, sh, rMax), sw, sh, rBlur);
  const envB = boxBlurChannelSeparable(dilateChannelSeparable(bCh, sw, sh, rMax), sw, sh, rBlur);

  const fullEnv = new Uint8Array(image.width * image.height * 3);
  const maxSx = sw - 1;
  const maxSy = sh - 1;
  const xScale = image.width > 1 ? maxSx / (image.width - 1) : 0;
  const yScale = image.height > 1 ? maxSy / (image.height - 1) : 0;

  for (let y = 0; y < image.height; y++) {
    const sy = y * yScale;
    const y0 = Math.floor(sy);
    const y1 = Math.min(maxSy, y0 + 1);
    const fy = sy - y0;
    const row0 = y0 * sw;
    const row1 = y1 * sw;
    for (let x = 0; x < image.width; x++) {
      const sx = x * xScale;
      const x0 = Math.floor(sx);
      const x1 = Math.min(maxSx, x0 + 1);
      const fx = sx - x0;

      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const i00 = row0 + x0;
      const i10 = row0 + x1;
      const i01 = row1 + x0;
      const i11 = row1 + x1;

      const dst = (y * image.width + x) * 3;
      fullEnv[dst] = Math.round(envR[i00] * w00 + envR[i10] * w10 + envR[i01] * w01 + envR[i11] * w11);
      fullEnv[dst + 1] = Math.round(envG[i00] * w00 + envG[i10] * w10 + envG[i01] * w01 + envG[i11] * w11);
      fullEnv[dst + 2] = Math.round(envB[i00] * w00 + envB[i10] * w10 + envB[i01] * w01 + envB[i11] * w11);
    }
  }

  return fullEnv;
}

// Precomputed 3-zone document luminance transfer LUT for Pro Enhance
const ENHANCE_LUMA_LUT = (() => {
  const lut = new Uint8Array(256);
  for (let L = 0; L < 256; L++) {
    if (L >= 224) {
      lut[L] = 255;
    } else if (L >= 185) {
      const t = (L - 185) / (224 - 185);
      // Smooth Hermite ramp from 205..255 preserving faint ruled lines without black noise
      const smooth = t * t * (3 - 2 * t);
      lut[L] = clampByte(205 + smooth * 50);
    } else if (L <= 65) {
      lut[L] = 0;
    } else {
      const t = (L - 65) / (185 - 65);
      lut[L] = clampByte(205 * Math.pow(t, 1.62));
    }
  }
  return lut;
})();

/** Separable 3x3 Gaussian noise-gated unsharp mask for crisp ink edges without paper speckle. */
export function applyUnsharpMask(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  amount = 0.65,
  threshold = 6,
): Uint8ClampedArray {
  const count = width * height;
  const hBlur = new Float32Array(count * 3);
  const vBlur = new Float32Array(count * 3);

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const xm = Math.max(0, x - 1);
      const xp = Math.min(width - 1, x + 1);
      const im = (row + xm) * 4;
      const ic = (row + x) * 4;
      const ip = (row + xp) * 4;
      const d = (row + x) * 3;
      hBlur[d] = (data[im] + 2 * data[ic] + data[ip]) * 0.25;
      hBlur[d + 1] = (data[im + 1] + 2 * data[ic + 1] + data[ip + 1]) * 0.25;
      hBlur[d + 2] = (data[im + 2] + 2 * data[ic + 2] + data[ip + 2]) * 0.25;
    }
  }

  for (let y = 0; y < height; y++) {
    const ym = Math.max(0, y - 1);
    const yp = Math.min(height - 1, y + 1);
    for (let x = 0; x < width; x++) {
      const im = (ym * width + x) * 3;
      const ic = (y * width + x) * 3;
      const ip = (yp * width + x) * 3;
      vBlur[ic] = (hBlur[im] + 2 * hBlur[ic] + hBlur[ip]) * 0.25;
      vBlur[ic + 1] = (hBlur[im + 1] + 2 * hBlur[ic + 1] + hBlur[ip + 1]) * 0.25;
      vBlur[ic + 2] = (hBlur[im + 2] + 2 * hBlur[ic + 2] + hBlur[ip + 2]) * 0.25;
    }
  }

  const out = new Uint8ClampedArray(data.length);
  for (let i = 0, p = 0, b = 0; i < count; i++, p += 4, b += 3) {
    for (let c = 0; c < 3; c++) {
      const orig = data[p + c];
      const diff = orig - vBlur[b + c];
      out[p + c] = Math.abs(diff) > threshold ? clampByte(orig + amount * diff) : orig;
    }
    out[p + 3] = 255;
  }
  return out;
}

/** Pro Enhance preset: pure-white paper floor, jet-black ink pull, colored line preservation, and unsharp mask. */
export function applyEnhancePreset(image: RawImage): Uint8ClampedArray {
  const { width, height, data } = image;
  const env = estimatePaperEnvelope(image);
  const count = width * height;
  const mapped = new Uint8ClampedArray(data.length);

  for (let i = 0, p = 0, e = 0; i < count; i++, p += 4, e += 3) {
    const fR = Math.min(255, (data[p] / Math.max(32, env[e])) * 255);
    const fG = Math.min(255, (data[p + 1] / Math.max(32, env[e + 1])) * 255);
    const fB = Math.min(255, (data[p + 2] / Math.max(32, env[e + 2])) * 255);

    const luma = 0.2126 * fR + 0.7152 * fG + 0.0722 * fB;
    const targetL = ENHANCE_LUMA_LUT[clampByte(luma)];
    const chroma = Math.max(fR, fG, fB) - Math.min(fR, fG, fB);

    if (targetL >= 255 && chroma < 14) {
      mapped[p] = 255;
      mapped[p + 1] = 255;
      mapped[p + 2] = 255;
    } else if (chroma >= 14) {
      // Preserve hue on colored ink & pink/blue notebook lines with mild chroma boost
      const scale = luma > 1 ? targetL / luma : 0;
      const rScaled = fR * scale;
      const gScaled = fG * scale;
      const bScaled = fB * scale;
      mapped[p] = clampByte(targetL + (rScaled - targetL) * 1.16);
      mapped[p + 1] = clampByte(targetL + (gScaled - targetL) * 1.16);
      mapped[p + 2] = clampByte(targetL + (bScaled - targetL) * 1.16);
    } else {
      // Neutral paper/dark ink -> crisp monochrome black/grey without color fringing
      mapped[p] = targetL;
      mapped[p + 1] = targetL;
      mapped[p + 2] = targetL;
    }
    mapped[p + 3] = 255;
  }

  return applyUnsharpMask(mapped, width, height, 0.65, 6);
}

/** Lighten preset: flat-field shadow removal + gentle white floor without heavy ink black-point pull. */
export function applyLightenPreset(image: RawImage): Uint8ClampedArray {
  const { width, height, data } = image;
  const env = estimatePaperEnvelope(image);
  const count = width * height;
  const out = new Uint8ClampedArray(data.length);

  for (let i = 0, p = 0, e = 0; i < count; i++, p += 4, e += 3) {
    let r = Math.min(255, (data[p] / Math.max(32, env[e])) * 255);
    let g = Math.min(255, (data[p + 1] / Math.max(32, env[e + 1])) * 255);
    let b = Math.min(255, (data[p + 2] / Math.max(32, env[e + 2])) * 255);

    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (luma >= 232) {
      r = 255;
      g = 255;
      b = 255;
    } else {
      r = (r - 128) * 1.08 + 128;
      g = (g - 128) * 1.08 + 128;
      b = (b - 128) * 1.08 + 128;
    }

    out[p] = clampByte(r);
    out[p + 1] = clampByte(g);
    out[p + 2] = clampByte(b);
    out[p + 3] = 255;
  }
  return out;
}
