import { describe, expect, it } from 'vitest';
import { applyFilter } from '../../src/cv/filters';
import { processPageSync } from '../../src/cv/pipeline';
import { rotateImage } from '../../src/cv/rotate';
import { FULL_QUAD } from '../../src/cv/types';
import { createDocumentFixture, createSolidImage } from './fixtures';

function avgRegionLuma(
  img: { width: number; height: number; data: Uint8ClampedArray },
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): number {
  let sum = 0;
  let count = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * img.width + x) * 4;
      sum += 0.2126 * img.data[i] + 0.7152 * img.data[i + 1] + 0.0722 * img.data[i + 2];
      count++;
    }
  }
  return sum / Math.max(1, count);
}

describe('rotateImage', () => {
  it('transposes landscape dimensions cleanly on 90 and 270 degree rotations (Review Focus #2)', () => {
    const img = createSolidImage(160, 90, 200, 100, 50);
    // Mark top-left pixel uniquely
    img.data[0] = 255;
    img.data[1] = 0;
    img.data[2] = 0;

    const r90 = rotateImage(img, 90);
    expect(r90.width).toBe(90);
    expect(r90.height).toBe(160);
    // Original (0,0) moves to top-right (width - 1, 0) on 90deg clockwise
    const topRightIdx = (r90.width - 1) * 4;
    expect(r90.data[topRightIdx]).toBe(255);
    expect(r90.data[topRightIdx + 1]).toBe(0);

    const r270 = rotateImage(img, 270);
    expect(r270.width).toBe(90);
    expect(r270.height).toBe(160);
    // Original (0,0) moves to bottom-left (0, height - 1) on 270deg clockwise
    const bottomLeftIdx = (r270.height - 1) * r270.width * 4;
    expect(r270.data[bottomLeftIdx]).toBe(255);

    const r0 = rotateImage(img, 0);
    expect(r0.width).toBe(160);
    expect(r0.height).toBe(90);
    expect(r0.data).not.toBe(img.data);
    expect(r0.data[0]).toBe(255);

    const r180 = rotateImage(img, 180);
    expect(r180.width).toBe(160);
    expect(r180.height).toBe(90);
    // Original (0,0) moves to bottom-right (width - 1, height - 1) on 180deg clockwise
    const bottomRightIdx = ((r180.height - 1) * r180.width + (r180.width - 1)) * 4;
    expect(r180.data[bottomRightIdx]).toBe(255);
  });
});

describe('applyFilter & processPageSync', () => {
  it('grayscale produces neutral RGB channels', () => {
    const src = createSolidImage(40, 40, 220, 80, 40);
    const out = applyFilter(src, { preset: 'grayscale', brightness: 0, contrast: 0 });
    expect(out.data[0]).toBe(out.data[1]);
    expect(out.data[1]).toBe(out.data[2]);
  });

  it('magic filter flattens a synthetic 50% shadow gradient across white paper', () => {
    const shadowed = createDocumentFixture({
      width: 240,
      height: 180,
      quad: FULL_QUAD,
      paper: [240, 240, 236],
      shadowRightHalf: true,
      withTextBars: true,
    });

    const out = applyFilter(shadowed, { preset: 'magic', brightness: 0, contrast: 0 });
    const leftPaper = avgRegionLuma(out, 20, 20, 90, 50);
    const rightShadowPaper = avgRegionLuma(out, 150, 20, 220, 50);
    expect(rightShadowPaper).toBeGreaterThan(210);
    expect(Math.abs(leftPaper - rightShadowPaper)).toBeLessThan(25);
  });

  it('bw filter keeps shadowed paper white and text bars dark', () => {
    const shadowed = createDocumentFixture({
      width: 240,
      height: 180,
      quad: FULL_QUAD,
      paper: [240, 240, 240],
      shadowRightHalf: true,
      withTextBars: true,
    });

    const out = applyFilter(shadowed, { preset: 'bw', brightness: 0, contrast: 0 });
    const paperMean = avgRegionLuma(out, 150, 15, 220, 45);
    const textMean = avgRegionLuma(out, 90, 65, 150, 69);
    expect(paperMean).toBeGreaterThan(240);
    expect(textMean).toBeLessThan(80);
  });

  it('processPageSync chains warp -> rotate -> filter monotonically with brightness', () => {
    const src = createSolidImage(100, 80, 120, 120, 120);
    const darker = processPageSync({
      image: src,
      quad: FULL_QUAD,
      rotation: 90,
      filter: { preset: 'original', brightness: -20, contrast: 0 },
      maxOutputEdge: 1000,
    });
    const brighter = processPageSync({
      image: src,
      quad: FULL_QUAD,
      rotation: 90,
      filter: { preset: 'original', brightness: 20, contrast: 0 },
      maxOutputEdge: 1000,
    });
    // warpPerspective computes output span over [0..width-1] x [0..height-1] (99x79 for 100x80 FULL_QUAD),
    // which 90deg rotation transposes to 79x99.
    expect(darker.width).toBe(79);
    expect(darker.height).toBe(99);
    expect(brighter.data[0]).toBeGreaterThan(darker.data[0]);
  });

  it('contrast adjustment increases separation around mid-gray', () => {
    const dark = createSolidImage(10, 10, 90, 90, 90);
    const light = createSolidImage(10, 10, 170, 170, 170);
    const darkBoosted = applyFilter(dark, { preset: 'original', brightness: 0, contrast: 25 });
    const lightBoosted = applyFilter(light, { preset: 'original', brightness: 0, contrast: 25 });
    expect(lightBoosted.data[0] - darkBoosted.data[0]).toBeGreaterThan(170 - 90);
  });
});
