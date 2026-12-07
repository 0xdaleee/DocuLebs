import { downscaleImage } from './grayscale';
import type { RawImage } from './types';

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

/** O(n) 1D sliding-window maximum or minimum using a monotonic deque. */
function slidingExtremum1D(
  src: Uint8Array,
  dst: Uint8Array,
  offset: number,
  length: number,
  stride: number,
  radius: number,
  deque: Int32Array,
  isMax: boolean,
): void {
  let head = 0;
  let tail = 0;
  const initEnd = Math.min(length - 1, radius);
  for (let i = 0; i <= initEnd; i++) {
    const val = src[offset + i * stride];
    while (
      tail > head &&
      (isMax
        ? src[offset + deque[tail - 1] * stride] <= val
        : src[offset + deque[tail - 1] * stride] >= val)
    ) {
      tail--;
    }
    deque[tail++] = i;
  }

  for (let i = 0; i < length; i++) {
    const left = i - radius;
    while (head < tail && deque[head] < left) head++;
    dst[offset + i * stride] = src[offset + deque[head] * stride];

    const nextRight = i + radius + 1;
    if (nextRight < length) {
      const val = src[offset + nextRight * stride];
      while (
        tail > head &&
        (isMax
          ? src[offset + deque[tail - 1] * stride] <= val
          : src[offset + deque[tail - 1] * stride] >= val)
      ) {
        tail--;
      }
      deque[tail++] = nextRight;
    }
  }
}

function morphChannelSeparable(
  ch: Uint8Array,
  width: number,
  height: number,
  radius: number,
  isMax: boolean,
): Uint8Array {
  if (radius <= 0) return new Uint8Array(ch);
  const temp = new Uint8Array(width * height);
  const out = new Uint8Array(width * height);
  const deque = new Int32Array(Math.max(width, height));

  for (let y = 0; y < height; y++) {
    slidingExtremum1D(ch, temp, y * width, width, 1, radius, deque, isMax);
  }
  for (let x = 0; x < width; x++) {
    slidingExtremum1D(temp, out, x, height, width, radius, deque, isMax);
  }
  return out;
}

function boxBlurChannelSeparable(
  ch: Uint8Array,
  width: number,
  height: number,
  radius: number,
): Uint8Array {
  if (radius <= 0) return new Uint8Array(ch);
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
 * Downscales a single channel using the 2nd-darkest value per block (robust minimum),
 * capturing thin 2-3px pen strokes accurately without being fooled by isolated 1px sensor noise.
 */
function downscaleChannelRobustMin(
  ch: Uint8Array,
  width: number,
  height: number,
  targetEdge: number,
): { width: number; height: number; data: Uint8Array } {
  const longest = Math.max(width, height);
  if (longest <= targetEdge) {
    return { width, height, data: new Uint8Array(ch) };
  }
  const scale = targetEdge / longest;
  const dw = Math.max(1, Math.round(width * scale));
  const dh = Math.max(1, Math.round(height * scale));
  const out = new Uint8Array(dw * dh);
  const xRatio = width / dw;
  const yRatio = height / dh;

  for (let y = 0; y < dh; y++) {
    const sy0 = Math.floor(y * yRatio);
    const sy1 = Math.min(height, Math.max(sy0 + 1, Math.floor((y + 1) * yRatio)));
    for (let x = 0; x < dw; x++) {
      const sx0 = Math.floor(x * xRatio);
      const sx1 = Math.min(width, Math.max(sx0 + 1, Math.floor((x + 1) * xRatio)));
      let min1 = 255;
      let min2 = 255;
      let cnt = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        const row = sy * width;
        for (let sx = sx0; sx < sx1; sx++) {
          const v = ch[row + sx];
          if (v <= min1) {
            min2 = min1;
            min1 = v;
          } else if (v < min2) {
            min2 = v;
          }
          cnt++;
        }
      }
      out[y * dw + x] = cnt >= 4 ? min2 : min1;
    }
  }
  return { width: dw, height: dh, data: out };
}

function upsampleSingleChannel(
  small: Uint8Array,
  sw: number,
  sh: number,
  dw: number,
  dh: number,
): Uint8Array {
  const out = new Uint8Array(dw * dh);
  const maxSx = sw - 1;
  const maxSy = sh - 1;
  const xScale = dw > 1 ? maxSx / (dw - 1) : 0;
  const yScale = dh > 1 ? maxSy / (dh - 1) : 0;

  for (let y = 0; y < dh; y++) {
    const sy = y * yScale;
    const y0 = Math.floor(sy);
    const y1 = Math.min(maxSy, y0 + 1);
    const fy = sy - y0;
    const row0 = y0 * sw;
    const row1 = y1 * sw;
    for (let x = 0; x < dw; x++) {
      const sx = x * xScale;
      const x0 = Math.floor(sx);
      const x1 = Math.min(maxSx, x0 + 1);
      const fx = sx - x0;
      const v =
        small[row0 + x0] * (1 - fx) * (1 - fy) +
        small[row0 + x1] * fx * (1 - fy) +
        small[row1 + x0] * (1 - fx) * fy +
        small[row1 + x1] * fx * fy;
      out[y * dw + x] = Math.round(v);
    }
  }
  return out;
}

function closeAndSmoothChannel(
  ch: Uint8Array,
  sw: number,
  sh: number,
  rMax: number,
  rErode: number,
  rBlur: number,
): Uint8Array {
  const dilated = morphChannelSeparable(ch, sw, sh, rMax, true);
  const closed = morphChannelSeparable(dilated, sw, sh, rErode, false);
  return boxBlurChannelSeparable(closed, sw, sh, rBlur);
}

/**
 * Estimates per-pixel RGB paper surface illumination (3 bytes/pixel) by running
 * separable morphological closing (dilate -> erode) + box blur on a 4x-downscaled copy
 * and bilinearly upsampling, tracking shadows and page-edge creases tightly without
 * haloing across ink strokes.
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

  const minSmall = Math.min(sw, sh);
  const maxSafeRadius = Math.max(1, Math.floor(minSmall / 2));
  const rMax = Math.min(maxSafeRadius, Math.max(4, Math.min(14, Math.round(minSmall * 0.024))));
  const rErode = Math.min(rMax, Math.max(1, Math.round(rMax * 0.7)));
  const rBlur = Math.min(maxSafeRadius, Math.max(2, Math.round(rMax * 0.65)));

  const envR = closeAndSmoothChannel(rCh, sw, sh, rMax, rErode, rBlur);
  const envG = closeAndSmoothChannel(gCh, sw, sh, rMax, rErode, rBlur);
  const envB = closeAndSmoothChannel(bCh, sw, sh, rMax, rErode, rBlur);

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

/** Separable 3x3 Gaussian blur on a single-channel Float32 luminance buffer. */
function gaussianBlurLuma3(src: Float32Array, width: number, height: number): Float32Array {
  const tmp = new Float32Array(width * height);
  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const xm = Math.max(0, x - 1);
      const xp = Math.min(width - 1, x + 1);
      tmp[row + x] = (src[row + xm] + 2 * src[row + x] + src[row + xp]) * 0.25;
    }
  }
  for (let y = 0; y < height; y++) {
    const ym = Math.max(0, y - 1) * width;
    const y0 = y * width;
    const yp = Math.min(height - 1, y + 1) * width;
    for (let x = 0; x < width; x++) {
      out[y0 + x] = (tmp[ym + x] + 2 * tmp[y0 + x] + tmp[yp + x]) * 0.25;
    }
  }
  return out;
}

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

  const out = new Uint8ClampedArray(data.length);
  for (let y = 0; y < height; y++) {
    const ym = Math.max(0, y - 1);
    const yp = Math.min(height - 1, y + 1);
    const row = y * width;
    const rowM = ym * width;
    const rowP = yp * width;
    for (let x = 0; x < width; x++) {
      const p = (row + x) * 4;
      const im = (rowM + x) * 3;
      const ic = (row + x) * 3;
      const ip = (rowP + x) * 3;
      for (let c = 0; c < 3; c++) {
        const blur = (hBlur[im + c] + 2 * hBlur[ic + c] + hBlur[ip + c]) * 0.25;
        const orig = data[p + c];
        const diff = orig - blur;
        out[p + c] = Math.abs(diff) > threshold ? clampByte(orig + amount * diff) : orig;
      }
      out[p + 3] = 255;
    }
  }
  return out;
}

/**
 * Pro Enhance preset:
 * 1. Morphological closing paper-surface illumination flattening (`estimatePaperEnvelope`)
 * 2. Per-channel flat-field white balance
 * 3. Pre-tone-curve 3x3 dark-biased stroke crisping (re-condenses thin & glare-softened strokes)
 * 4. Local adaptive ink-floor estimation (recovers specular glare-hit ballpoint ink to jet-black
 *    without darkening blank paper or erasing continuous ruled notebook lines)
 * 5. Spotless `#FFFFFF` white floor + vivid chroma-preserving color reconstruction
 * 6. Subtle noise-gated 3x3 post-sharpen for laser-print edges
 */
export function applyEnhancePreset(image: RawImage): Uint8ClampedArray {
  const { width, height, data } = image;
  const env = estimatePaperEnvelope(image);
  const count = width * height;

  const fR = new Float32Array(count);
  const fG = new Float32Array(count);
  const fB = new Float32Array(count);
  const fLuma = new Float32Array(count);

  for (let i = 0, p = 0, e = 0; i < count; i++, p += 4, e += 3) {
    const r = Math.min(255, (data[p] / Math.max(24, env[e])) * 255);
    const g = Math.min(255, (data[p + 1] / Math.max(24, env[e + 1])) * 255);
    const b = Math.min(255, (data[p + 2] / Math.max(24, env[e + 2])) * 255);
    fR[i] = r;
    fG[i] = g;
    fB[i] = b;
    fLuma[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  // Pre-tone-curve tight 3x3 dark-biased unsharp mask: deepens thin pen stroke cores without bloat
  const blurL = gaussianBlurLuma3(fLuma, width, height);
  const sharpL = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const diff = fLuma[i] - blurL[i];
    let s = fLuma[i];
    if (diff < -2.5) {
      s = fLuma[i] + 1.25 * diff;
    } else if (diff > 3.5) {
      s = fLuma[i] + 0.35 * diff;
    }
    sharpL[i] = clampByte(s);
  }

  // Local adaptive ink-floor envelope on 4x downscale so glare-hit ink tracks local black point
  const targetEdge = Math.max(32, Math.min(600, Math.round(Math.max(width, height) / 4)));
  const lSmall = downscaleChannelRobustMin(sharpL, width, height, targetEdge);
  const sw = lSmall.width;
  const sh = lSmall.height;
  const minSmall = Math.min(sw, sh);
  const rMin = Math.min(
    Math.max(1, Math.floor(minSmall / 2)),
    Math.max(8, Math.min(22, Math.round(minSmall * 0.055))),
  );
  const darkEnv = upsampleSingleChannel(
    boxBlurChannelSeparable(morphChannelSeparable(lSmall.data, sw, sh, rMin, false), sw, sh, rMin),
    sw,
    sh,
    width,
    height,
  );

  const mapped = new Uint8ClampedArray(data.length);
  const whitePt = 233;

  for (let i = 0, p = 0; i < count; i++, p += 4) {
    const sL = sharpL[i];
    const dMin = darkEnv[i];
    const inkPresence = Math.max(0, Math.min(1, (192 - dMin) / 48));
    const adaptedBlack = Math.max(76, Math.min(142, dMin + 28));
    const blackPt = 76 + (adaptedBlack - 76) * inkPresence;

    let targetL: number;
    if (sL >= whitePt) {
      targetL = 255;
    } else if (sL <= blackPt) {
      targetL = 0;
    } else {
      const t = (sL - blackPt) / (whitePt - blackPt);
      if (t < 0.6) {
        const u = t / 0.6;
        targetL = clampByte(130 * Math.pow(u, 1.9));
      } else {
        const u = (t - 0.6) / 0.4;
        targetL = clampByte(130 + 125 * Math.pow(u, 0.85));
      }
    }

    const r = fR[i];
    const g = fG[i];
    const b = fB[i];
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);

    if (targetL >= 254 && chroma < 14) {
      mapped[p] = 255;
      mapped[p + 1] = 255;
      mapped[p + 2] = 255;
    } else if (chroma >= 12) {
      // Preserve hue on colored ink & pink/blue notebook lines with vivid chroma boost
      const origL = fLuma[i];
      const scale = origL > 1 ? targetL / origL : 0;
      const rScaled = r * scale;
      const gScaled = g * scale;
      const bScaled = b * scale;
      mapped[p] = clampByte(targetL + (rScaled - targetL) * 1.65);
      mapped[p + 1] = clampByte(targetL + (gScaled - targetL) * 1.65);
      mapped[p + 2] = clampByte(targetL + (bScaled - targetL) * 1.65);
    } else {
      // Neutral paper/dark ink -> crisp monochrome black/grey without color fringing
      mapped[p] = targetL;
      mapped[p + 1] = targetL;
      mapped[p + 2] = targetL;
    }
    mapped[p + 3] = 255;
  }

  return applyUnsharpMask(mapped, width, height, 0.35, 8);
}

/** Lighten preset: flat-field shadow removal + gentle white floor without heavy ink black-point pull. */
export function applyLightenPreset(image: RawImage): Uint8ClampedArray {
  const { width, height, data } = image;
  const env = estimatePaperEnvelope(image);
  const count = width * height;
  const out = new Uint8ClampedArray(data.length);

  for (let i = 0, p = 0, e = 0; i < count; i++, p += 4, e += 3) {
    let r = Math.min(255, (data[p] / Math.max(24, env[e])) * 255);
    let g = Math.min(255, (data[p + 1] / Math.max(24, env[e + 1])) * 255);
    let b = Math.min(255, (data[p + 2] / Math.max(24, env[e + 2])) * 255);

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
