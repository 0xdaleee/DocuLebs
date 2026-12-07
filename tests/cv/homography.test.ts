import { describe, expect, it } from 'vitest';
import { computeInverseHomography, warpPerspective } from '../../src/cv/homography';
import type { Quad } from '../../src/cv/types';
import { createDocumentFixture } from './fixtures';

describe('computeInverseHomography', () => {
  it('returns null for singular or collinear source quads', () => {
    const collinear: Quad = [
      { x: 10, y: 10 },
      { x: 40, y: 40 },
      { x: 70, y: 70 },
      { x: 100, y: 100 },
    ];
    expect(computeInverseHomography(100, 100, collinear)).toBeNull();
  });

  it('returns null for 2-duplicate-corner and 3-collinear triangle quads', () => {
    const duplicateCorner: Quad = [
      { x: 10, y: 10 },
      { x: 10, y: 10 },
      { x: 90, y: 10 },
      { x: 50, y: 90 },
    ];
    const threeCollinear: Quad = [
      { x: 10, y: 10 },
      { x: 50, y: 10 },
      { x: 90, y: 10 },
      { x: 50, y: 90 },
    ];
    expect(computeInverseHomography(100, 100, duplicateCorner)).toBeNull();
    expect(computeInverseHomography(100, 100, threeCollinear)).toBeNull();
  });
});

describe('warpPerspective', () => {
  it('warps a skewed white document on a dark desk into an all-white rectangle', () => {
    const quad: Quad = [
      { x: 0.2, y: 0.15 },
      { x: 0.8, y: 0.18 },
      { x: 0.88, y: 0.85 },
      { x: 0.12, y: 0.82 },
    ];
    const src = createDocumentFixture({
      width: 500,
      height: 600,
      quad,
      bg: [10, 10, 10],
      paper: [248, 248, 248],
    });

    const warped = warpPerspective(src, quad, 1000);
    expect(warped.width).toBeGreaterThan(250);
    expect(warped.height).toBeGreaterThan(300);

    // Sample interior (8%..92%) — should all be bright paper, not dark desk
    let minLum = 255;
    for (let y = Math.floor(warped.height * 0.08); y < Math.floor(warped.height * 0.92); y += 8) {
      for (let x = Math.floor(warped.width * 0.08); x < Math.floor(warped.width * 0.92); x += 8) {
        const idx = (y * warped.width + x) * 4;
        minLum = Math.min(minLum, warped.data[idx]);
      }
    }
    expect(minLum).toBeGreaterThan(220);
  });

  it('respects maxOutputEdge cap while preserving aspect ratio', () => {
    const quad: Quad = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ];
    const src = createDocumentFixture({ width: 1200, height: 600, quad });
    const warped = warpPerspective(src, quad, 400);

    expect(warped.width).toBe(400);
    expect(warped.height).toBe(200);
  });

  it('handles collapsed or bow-tie degenerate quads safely without NaN or throwing (Review Focus #1)', () => {
    const src = createDocumentFixture({
      width: 200,
      height: 200,
      quad: [
        { x: 0.1, y: 0.1 },
        { x: 0.9, y: 0.1 },
        { x: 0.9, y: 0.9 },
        { x: 0.1, y: 0.9 },
      ],
    });

    const collapsed: Quad = [
      { x: 0.5, y: 0.5 },
      { x: 0.5, y: 0.5 },
      { x: 0.5, y: 0.5 },
      { x: 0.5, y: 0.5 },
    ];
    const bowTie: Quad = [
      { x: 0.2, y: 0.2 },
      { x: 0.8, y: 0.8 },
      { x: 0.8, y: 0.2 },
      { x: 0.2, y: 0.8 },
    ];
    const collinear: Quad = [
      { x: 0.1, y: 0.1 },
      { x: 0.35, y: 0.35 },
      { x: 0.65, y: 0.65 },
      { x: 0.9, y: 0.9 },
    ];

    for (const badQuad of [collapsed, bowTie, collinear]) {
      const out = warpPerspective(src, badQuad, 400);
      expect(out.width).toBeGreaterThanOrEqual(1);
      expect(out.height).toBeGreaterThanOrEqual(1);
      expect(out.data.length).toBe(out.width * out.height * 4);
      expect(Number.isNaN(out.data[0])).toBe(false);
    }
  });

  it('falls back cleanly on 2-duplicate-corner and 3-collinear triangle quads', () => {
    const src = createDocumentFixture({
      width: 200,
      height: 200,
      quad: [
        { x: 0.1, y: 0.1 },
        { x: 0.9, y: 0.1 },
        { x: 0.9, y: 0.9 },
        { x: 0.1, y: 0.9 },
      ],
    });

    const duplicateCorner: Quad = [
      { x: 0.1, y: 0.1 },
      { x: 0.1, y: 0.1 },
      { x: 0.9, y: 0.1 },
      { x: 0.5, y: 0.9 },
    ];
    const threeCollinear: Quad = [
      { x: 0.1, y: 0.1 },
      { x: 0.5, y: 0.1 },
      { x: 0.9, y: 0.1 },
      { x: 0.5, y: 0.9 },
    ];

    for (const badQuad of [duplicateCorner, threeCollinear]) {
      const out = warpPerspective(src, badQuad, 400);
      expect(out.width).toBe(src.width);
      expect(out.height).toBe(src.height);
      expect(out.data.length).toBe(src.data.length);
      expect(out.data.every((v, i) => v === src.data[i])).toBe(true);
      expect(out.data).not.toBe(src.data);
    }
  });

  it('caps both extreme-aspect quads and degenerate fallbacks to maxOutputEdge on large images', () => {
    const src = createDocumentFixture({
      width: 1200,
      height: 600,
      quad: [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
        { x: 0, y: 1 },
      ],
    });

    // 0.006 * 599 = 3.594 -> outH = 4 before scale; 4 * (400 / 1200) = 1.33 -> must clamp >= 2
    const extremeAspect: Quad = [
      { x: 0, y: 0.497 },
      { x: 1, y: 0.497 },
      { x: 1, y: 0.503 },
      { x: 0, y: 0.503 },
    ];
    const warpedExtreme = warpPerspective(src, extremeAspect, 400);
    expect(warpedExtreme.width).toBe(400);
    expect(warpedExtreme.height).toBe(2);
    expect(Math.max(warpedExtreme.width, warpedExtreme.height)).toBeLessThanOrEqual(400);

    const collapsed: Quad = [
      { x: 0.5, y: 0.5 },
      { x: 0.5, y: 0.5 },
      { x: 0.5, y: 0.5 },
      { x: 0.5, y: 0.5 },
    ];
    const fallbackOut = warpPerspective(src, collapsed, 400);
    expect(fallbackOut.width).toBe(400);
    expect(fallbackOut.height).toBe(200);
    expect(Math.max(fallbackOut.width, fallbackOut.height)).toBeLessThanOrEqual(400);
    expect(fallbackOut.data).not.toBe(src.data);
  });
});
