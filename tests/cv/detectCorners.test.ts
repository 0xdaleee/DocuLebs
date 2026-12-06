import { describe, expect, it } from 'vitest';
import { orderQuadClockwise } from '../../src/cv/contours';
import { detectCorners } from '../../src/cv/detectCorners';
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
});
