import { describe, expect, it } from 'vitest';
import { orderQuadClockwise } from '../../src/cv/contours';
import { detectCorners } from '../../src/cv/detectCorners';
import { detectEdgesCanny, dilate3x3, gaussianBlur5x5 } from '../../src/cv/edges';
import {
  buildIntegralImage,
  downscaleImage,
  queryIntegralSum,
  rgbaToGrayscale,
} from '../../src/cv/grayscale';
import { FALLBACK_QUAD, type Quad } from '../../src/cv/types';
import { createDocumentFixture, createSolidImage } from './fixtures';

function maxCornerError(actual: Quad, expected: Quad): number {
  let maxErr = 0;
  for (let i = 0; i < 4; i++) {
    const dx = actual[i].x - expected[i].x;
    const dy = actual[i].y - expected[i].y;
    maxErr = Math.max(maxErr, Math.hypot(dx, dy));
  }
  return maxErr;
}

describe('detectCorners', () => {
  it('detects a centered rectangular document on a dark desk within 3% tolerance', () => {
    const expected: Quad = [
      { x: 0.16, y: 0.14 },
      { x: 0.84, y: 0.14 },
      { x: 0.84, y: 0.86 },
      { x: 0.16, y: 0.86 },
    ];
    const image = createDocumentFixture({ width: 400, height: 500, quad: expected });
    const result = detectCorners(image);

    expect(result.usedFallback).toBe(false);
    expect(result.confidence).toBeGreaterThanOrEqual(0.35);
    expect(maxCornerError(result.quad, expected)).toBeLessThan(0.03);
  });

  it('detects a skewed trapezoidal document in clockwise TL/TR/BR/BL order', () => {
    const expected: Quad = [
      { x: 0.22, y: 0.15 },
      { x: 0.78, y: 0.19 },
      { x: 0.88, y: 0.84 },
      { x: 0.12, y: 0.80 },
    ];
    const image = createDocumentFixture({
      width: 640,
      height: 800,
      quad: expected,
      withTextBars: true,
    });
    const result = detectCorners(image);

    expect(result.usedFallback).toBe(false);
    expect(maxCornerError(result.quad, expected)).toBeLessThan(0.04);
  });

  it('falls back gracefully to the 8% inset quad on uniform/low-contrast images', () => {
    const blank = createSolidImage(320, 400, 210, 210, 210);
    const result = detectCorners(blank);

    expect(result.usedFallback).toBe(true);
    expect(result.quad).toEqual(FALLBACK_QUAD);
  });

  it('detects a skewed document even with a harsh shadow across the right half', () => {
    const expected: Quad = [
      { x: 0.22, y: 0.15 },
      { x: 0.78, y: 0.19 },
      { x: 0.88, y: 0.84 },
      { x: 0.12, y: 0.80 },
    ];
    const image = createDocumentFixture({
      width: 640,
      height: 800,
      quad: expected,
      withTextBars: true,
      shadowRightHalf: true,
    });
    const result = detectCorners(image);

    expect(result.usedFallback).toBe(false);
    expect(maxCornerError(result.quad, expected)).toBeLessThan(0.04);
  });

  it('detects a ~38-degree rotated document exercising diagonal edge directions', () => {
    const expected: Quad = [
      { x: 0.508, y: 0.100 },
      { x: 0.886, y: 0.396 },
      { x: 0.492, y: 0.900 },
      { x: 0.114, y: 0.604 },
    ];
    const image = createDocumentFixture({
      width: 500,
      height: 500,
      quad: expected,
      withTextBars: true,
    });
    const result = detectCorners(image);

    expect(result.usedFallback).toBe(false);
    expect(result.confidence).toBeGreaterThanOrEqual(0.35);
    expect(maxCornerError(result.quad, expected)).toBeLessThan(0.04);
  });

  it('detects a landscape document accurately', () => {
    const expected: Quad = [
      { x: 0.14, y: 0.16 },
      { x: 0.86, y: 0.18 },
      { x: 0.84, y: 0.86 },
      { x: 0.12, y: 0.84 },
    ];
    const image = createDocumentFixture({
      width: 800,
      height: 600,
      quad: expected,
      withTextBars: true,
    });
    const result = detectCorners(image);

    expect(result.usedFallback).toBe(false);
    expect(maxCornerError(result.quad, expected)).toBeLessThan(0.03);
  });

  it('falls back to FALLBACK_QUAD on non-blank images whose contours are too small (<10% area)', () => {
    const tinyDoc: Quad = [
      { x: 0.41, y: 0.41 },
      { x: 0.59, y: 0.41 },
      { x: 0.59, y: 0.59 },
      { x: 0.41, y: 0.59 },
    ];
    const image = createDocumentFixture({ width: 400, height: 500, quad: tinyDoc });
    const result = detectCorners(image);

    expect(result.usedFallback).toBe(true);
    expect(result.quad).toEqual(FALLBACK_QUAD);
  });
});

describe('cv primitives', () => {
  it('orders shuffled quad vertices clockwise as TL/TR/BR/BL', () => {
    const tl = { x: 0.15, y: 0.12 };
    const tr = { x: 0.82, y: 0.18 };
    const br = { x: 0.88, y: 0.85 };
    const bl = { x: 0.10, y: 0.80 };
    expect(orderQuadClockwise([br, tl, bl, tr])).toEqual([tl, tr, br, bl]);
  });

  it('computes Rec. 709 grayscale, integral sums, and aspect-preserving downscaling', () => {
    const channel = new Uint8Array([1, 2, 3, 4, 5, 6]);
    const integral = buildIntegralImage(channel, 3, 2);
    expect(queryIntegralSum(integral, 3, 1, 0, 2, 1)).toBe(16);
    expect(queryIntegralSum(integral, 3, 0, 0, 2, 1)).toBe(21);

    const solid = createSolidImage(100, 50, 200, 100, 50);
    const gray = rgbaToGrayscale(solid);
    expect(gray.length).toBe(5000);
    expect(gray[0]).toBe(Math.round(0.2126 * 200 + 0.7152 * 100 + 0.0722 * 50));

    const scaled = downscaleImage(solid, 40);
    expect(scaled.width).toBe(40);
    expect(scaled.height).toBe(20);
  });

  it('applies gaussianBlur5x5 and dilate3x3 accurately', () => {
    const w = 9;
    const h = 9;
    const impulse = new Uint8Array(w * h);
    impulse[4 * w + 4] = 255;

    const blurred = gaussianBlur5x5(impulse, w, h);
    expect(blurred[4 * w + 4]).toBeGreaterThan(0);
    expect(blurred[4 * w + 4]).toBeLessThan(255);
    expect(blurred[4 * w + 3]).toBeGreaterThan(0);
    expect(blurred[3 * w + 4]).toBe(blurred[4 * w + 3]);

    const dilated = dilate3x3(impulse, w, h);
    let count = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const expectedVal = Math.abs(x - 4) <= 1 && Math.abs(y - 4) <= 1 ? 255 : 0;
        expect(dilated[y * w + x]).toBe(expectedVal);
        if (dilated[y * w + x] === 255) count++;
      }
    }
    expect(count).toBe(9);
  });

  it('retains diagonal edges (directions 1 and 3) with non-maximum suppression and suppresses moderate clutter', () => {
    const w = 32;
    const h = 32;

    // 45-degree diagonal ramp/step: gradient normal (+1, +1) -> direction 1
    const diag1 = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const d = x + y - 31;
        diag1[y * w + x] = d <= -2 ? 20 : d >= 2 ? 230 : Math.round(125 + d * 45);
      }
    }
    const res1 = detectEdgesCanny(diag1, w, h);
    let hits1 = 0;
    for (let y = 4; y < h - 4; y++) {
      const x = 31 - y;
      if (res1.edges[y * w + x] === 255) hits1++;
    }
    expect(hits1).toBeGreaterThanOrEqual(20);
    // Verify NMS keeps a crisp 1px ridge (pixels 2 steps off the diagonal must be suppressed)
    expect(res1.edges[10 * w + 18]).toBe(0);

    // 135-degree diagonal ramp/step: gradient normal (+1, -1) -> direction 3
    const diag3 = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const d = x - y;
        diag3[y * w + x] = d <= -2 ? 20 : d >= 2 ? 230 : Math.round(125 + d * 45);
      }
    }
    const res3 = detectEdgesCanny(diag3, w, h);
    let hits3 = 0;
    for (let i = 4; i < w - 4; i++) {
      if (res3.edges[i * w + i] === 255) hits3++;
    }
    expect(hits3).toBeGreaterThanOrEqual(20);
    expect(res3.edges[10 * w + 13]).toBe(0);

    // Moderate shadow step (~18 luma jump -> mag ~44..72) alongside a strong edge should be suppressed
    const mixed = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (x >= 22) mixed[y * w + x] = 240;
        else if (x >= 8) mixed[y * w + x] = 38;
        else mixed[y * w + x] = 20;
      }
    }
    const resMixed = detectEdgesCanny(mixed, w, h);
    // Strong edge at x=21..22 is detected, while moderate shadow step at x=7..8 is suppressed
    let strongHits = 0;
    let weakHits = 0;
    for (let y = 4; y < h - 4; y++) {
      if (resMixed.edges[y * w + 21] === 255 || resMixed.edges[y * w + 22] === 255) strongHits++;
      if (resMixed.edges[y * w + 7] === 255 || resMixed.edges[y * w + 8] === 255) weakHits++;
    }
    expect(strongHits).toBeGreaterThanOrEqual(20);
    expect(weakHits).toBe(0);
  });
});
