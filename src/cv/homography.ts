import { orderQuadClockwise } from './contours';
import { downscaleImage } from './grayscale';
import type { Quad, RawImage } from './types';

function solveLinear8x8(A: number[][], b: number[]): number[] | null {
  const n = 8;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > maxAbs) {
        maxAbs = v;
        pivotRow = r;
      }
    }
    if (maxAbs < 1e-10) return null;

    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }

    const pivot = M[col][col];
    for (let j = col; j <= n; j++) {
      M[col][j] /= pivot;
    }

    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      if (Math.abs(factor) < 1e-12) continue;
      for (let j = col; j <= n; j++) {
        M[r][j] -= factor * M[col][j];
      }
    }
  }

  return M.map((row) => row[n]);
}

/**
 * Computes 3x3 inverse homography mapping destination rectangle [0..dstW] x [0..dstH]
 * back to source quad pixel coordinates. Returns null if the quad is singular.
 */
export function computeInverseHomography(
  dstW: number,
  dstH: number,
  srcQuadPx: Quad,
): Float64Array | null {
  if (dstW <= 0 || dstH <= 0 || !Number.isFinite(dstW) || !Number.isFinite(dstH)) {
    return null;
  }

  const dst: Quad = [
    { x: 0, y: 0 },
    { x: dstW, y: 0 },
    { x: dstW, y: dstH },
    { x: 0, y: dstH },
  ];

  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const u = dst[i].x;
    const v = dst[i].y;
    const x = srcQuadPx[i].x;
    const y = srcQuadPx[i].y;
    A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]);
    b.push(x);
    A.push([0, 0, 0, u, v, 1, -u * y, -v * y]);
    b.push(y);
  }

  const h = solveLinear8x8(A, b);
  if (!h || h.some((v) => !Number.isFinite(v))) return null;

  const H = new Float64Array([h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1]);
  const det =
    H[0] * (H[4] * H[8] - H[5] * H[7]) -
    H[1] * (H[3] * H[8] - H[5] * H[6]) +
    H[2] * (H[3] * H[7] - H[4] * H[6]);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-8) return null;

  for (const pt of dst) {
    if (Math.abs(H[6] * pt.x + H[7] * pt.y + H[8]) < 1e-6) return null;
  }

  return H;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
}

function fallbackImage(image: RawImage, maxOutputEdge: number): RawImage {
  if (Math.max(image.width, image.height) > maxOutputEdge) {
    return downscaleImage(image, maxOutputEdge);
  }
  return {
    width: image.width,
    height: image.height,
    data: new Uint8ClampedArray(image.data),
  };
}

/**
 * Warps the normalized quad region of `image` into an upright rectangle capped at `maxOutputEdge`,
 * using bilinear sampling and falling back safely to a copy of `image` on degenerate quads.
 */
export function warpPerspective(
  image: RawImage,
  quad: Quad,
  maxOutputEdge: number,
): RawImage {
  const clamped: Quad = [
    { x: clamp01(quad[0].x), y: clamp01(quad[0].y) },
    { x: clamp01(quad[1].x), y: clamp01(quad[1].y) },
    { x: clamp01(quad[2].x), y: clamp01(quad[2].y) },
    { x: clamp01(quad[3].x), y: clamp01(quad[3].y) },
  ];
  const ordered = orderQuadClockwise(clamped);

  const srcPx: Quad = [
    { x: ordered[0].x * (image.width - 1), y: ordered[0].y * (image.height - 1) },
    { x: ordered[1].x * (image.width - 1), y: ordered[1].y * (image.height - 1) },
    { x: ordered[2].x * (image.width - 1), y: ordered[2].y * (image.height - 1) },
    { x: ordered[3].x * (image.width - 1), y: ordered[3].y * (image.height - 1) },
  ];

  const topW = Math.hypot(srcPx[1].x - srcPx[0].x, srcPx[1].y - srcPx[0].y);
  const botW = Math.hypot(srcPx[2].x - srcPx[3].x, srcPx[2].y - srcPx[3].y);
  const leftH = Math.hypot(srcPx[3].x - srcPx[0].x, srcPx[3].y - srcPx[0].y);
  const rightH = Math.hypot(srcPx[2].x - srcPx[1].x, srcPx[2].y - srcPx[1].y);

  let outW = Math.round(Math.max(topW, botW)) + 1;
  let outH = Math.round(Math.max(leftH, rightH)) + 1;

  // Guard degenerate quads cleanly by falling back to source image
  if (outW < 4 || outH < 4) {
    return fallbackImage(image, maxOutputEdge);
  }

  const longest = Math.max(outW, outH);
  if (longest > maxOutputEdge) {
    const scale = maxOutputEdge / longest;
    const minEdge = maxOutputEdge >= 2 ? 2 : 1;
    outW = Math.max(minEdge, Math.round(outW * scale));
    outH = Math.max(minEdge, Math.round(outH * scale));
  }

  const H = computeInverseHomography(outW - 1, outH - 1, srcPx);
  if (!H) {
    return fallbackImage(image, maxOutputEdge);
  }

  const out = new Uint8ClampedArray(outW * outH * 4);
  const src = image.data;
  const maxX = image.width - 1;
  const maxY = image.height - 1;

  for (let v = 0; v < outH; v++) {
    for (let u = 0; u < outW; u++) {
      const w = H[6] * u + H[7] * v + H[8];
      const invW = Math.abs(w) < 1e-9 ? 1 : 1 / w;
      const sx = Math.max(0, Math.min(maxX, (H[0] * u + H[1] * v + H[2]) * invW));
      const sy = Math.max(0, Math.min(maxY, (H[3] * u + H[4] * v + H[5]) * invW));

      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = Math.min(maxX, x0 + 1);
      const y1 = Math.min(maxY, y0 + 1);
      const fx = sx - x0;
      const fy = sy - y0;

      const i00 = (y0 * image.width + x0) * 4;
      const i10 = (y0 * image.width + x1) * 4;
      const i01 = (y1 * image.width + x0) * 4;
      const i11 = (y1 * image.width + x1) * 4;

      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const outIdx = (v * outW + u) * 4;
      out[outIdx] = Math.round(src[i00] * w00 + src[i10] * w10 + src[i01] * w01 + src[i11] * w11);
      out[outIdx + 1] = Math.round(
        src[i00 + 1] * w00 + src[i10 + 1] * w10 + src[i01 + 1] * w01 + src[i11 + 1] * w11,
      );
      out[outIdx + 2] = Math.round(
        src[i00 + 2] * w00 + src[i10 + 2] * w10 + src[i01 + 2] * w01 + src[i11 + 2] * w11,
      );
      out[outIdx + 3] = 255;
    }
  }

  return { width: outW, height: outH, data: out };
}
