import { describe, expect, it } from 'vitest';
import { applyEnhancePreset, applyLightenPreset, applyUnsharpMask } from '../../src/cv/enhance';
import { applyFilter } from '../../src/cv/filters';
import { generateFilterThumbnailsSync } from '../../src/cv/pipeline';
import { FULL_QUAD, normalizeFilterPreset, type RawImage } from '../../src/cv/types';
import { createSolidImage } from './fixtures';

/** Synthetic dimly lit lined-notebook photo: grey paper, 50% right spine shadow, pink margin line, pale blue rules, dark grey ink bars. */
function createNotebookFixture(width = 320, height = 240): RawImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 194;
      let g = 192;
      let b = 188;

      // Pink top margin rule at y = 36..38
      if (y >= 36 && y <= 38) {
        r = 212;
        g = 128;
        b = 158;
      } else if (y > 50 && y % 24 === 0) {
        // Pale blue horizontal notebook ruled lines
        r = 162;
        g = 176;
        b = 194;
      }

      // Faded grey handwritten ink strokes across both lit & shadowed halves
      if (x >= 40 && x <= 280 && ((y >= 88 && y <= 92) || (y >= 136 && y <= 140))) {
        r = 74;
        g = 76;
        b = 80;
      }

      // 50% shadow gradient across right half simulating curved notebook spine
      if (x > width * 0.55) {
        const factor = 0.56;
        r = Math.round(r * factor);
        g = Math.round(g * factor);
        b = Math.round(b * factor);
      }

      const idx = (y * width + x) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = 255;
    }
  }
  return { width, height, data };
}

function sampleRegionRgb(img: RawImage, x0: number, y0: number, x1: number, y1: number) {
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * img.width + x) * 4;
      r += img.data[i];
      g += img.data[i + 1];
      b += img.data[i + 2];
      n++;
    }
  }
  const denom = Math.max(1, n);
  return {
    r: r / denom,
    g: g / denom,
    b: b / denom,
    luma: (0.2126 * r + 0.7152 * g + 0.0722 * b) / denom,
  };
}

describe('Pro Enhance CV pipeline (Review Focus #1 & #2)', () => {
  it('maps legacy v1 magic preset to enhance cleanly', () => {
    expect(normalizeFilterPreset('magic')).toBe('enhance');
    expect(normalizeFilterPreset('enhance')).toBe('enhance');
    expect(normalizeFilterPreset('lighten')).toBe('lighten');
    expect(normalizeFilterPreset('unknown-preset')).toBe('enhance');

    const img = createNotebookFixture(160, 120);
    const viaEnhance = applyFilter(img, { preset: 'enhance', brightness: 0, contrast: 0 });
    const viaLegacy = applyFilter(img, {
      preset: 'magic' as unknown as 'enhance',
      brightness: 0,
      contrast: 0,
    });
    expect(viaLegacy.data).toEqual(viaEnhance.data);
  });

  it('whitens lit and 50%-shadowed notebook paper to pure white, pulls grey ink jet-black, and preserves pink margin chroma', () => {
    const notebook = createNotebookFixture(320, 240);
    const out: RawImage = {
      width: notebook.width,
      height: notebook.height,
      data: applyEnhancePreset(notebook),
    };

    const litPaper = sampleRegionRgb(out, 20, 56, 120, 70);
    const shadowPaper = sampleRegionRgb(out, 210, 56, 300, 70);
    expect(litPaper.luma).toBeGreaterThanOrEqual(248);
    expect(shadowPaper.luma).toBeGreaterThanOrEqual(248);

    const litInk = sampleRegionRgb(out, 60, 89, 130, 92);
    const shadowInk = sampleRegionRgb(out, 200, 89, 260, 92);
    expect(litInk.luma).toBeLessThanOrEqual(30);
    expect(shadowInk.luma).toBeLessThanOrEqual(35);

    // Pink top margin rule keeps pink chroma (R significantly > G)
    const pinkLine = sampleRegionRgb(out, 40, 36, 140, 39);
    expect(pinkLine.r - pinkLine.g).toBeGreaterThan(15);
  });

  it('recovers glare-hit ballpoint ink to deep black while keeping subtle horizontal notebook lines visible', () => {
    const w = 320;
    const h = 240;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let r = 224;
        let g = 224;
        let b = 222;

        // Subtle horizontal blue notebook lines (ratio ~0.87 like real photo)
        if (y >= 32 && y % 24 === 0) {
          r = 188;
          g = 198;
          b = 212;
        }

        // Glare-hit ballpoint ink strokes (ratio ~0.60, luma ~136 on 224 paper)
        if (x >= 60 && x <= 260 && ((y >= 88 && y <= 90) || (y >= 136 && y <= 138))) {
          r = 135;
          g = 136;
          b = 140;
        }

        const idx = (y * w + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }

    const out: RawImage = {
      width: w,
      height: h,
      data: applyEnhancePreset({ width: w, height: h, data }),
    };

    const blankPaper = sampleRegionRgb(out, 40, 54, 260, 68);
    const glareInk = sampleRegionRgb(out, 80, 89, 240, 90);
    const ruledLine = sampleRegionRgb(out, 40, 48, 260, 49);

    expect(blankPaper.luma).toBeGreaterThanOrEqual(252);
    expect(glareInk.luma).toBeLessThanOrEqual(25);
    expect(ruledLine.luma).toBeLessThanOrEqual(228);
    expect(ruledLine.luma).toBeGreaterThanOrEqual(150);
  });

  it('does not add speckle noise to uniform white paper under unsharp mask', () => {
    const blank = createSolidImage(80, 80, 242, 242, 242);
    const out = applyEnhancePreset(blank);
    for (let i = 0; i < out.length; i += 4) {
      expect(out[i]).toBe(255);
      expect(out[i + 1]).toBe(255);
      expect(out[i + 2]).toBe(255);
    }
  });

  it('lighten whitens shadowed paper while keeping ink softer than enhance', () => {
    const notebook = createNotebookFixture(240, 180);
    const enhanced: RawImage = {
      width: notebook.width,
      height: notebook.height,
      data: applyEnhancePreset(notebook),
    };
    const lightened: RawImage = {
      width: notebook.width,
      height: notebook.height,
      data: applyLightenPreset(notebook),
    };

    const lightShadowPaper = sampleRegionRgb(lightened, 160, 56, 220, 70);
    expect(lightShadowPaper.luma).toBeGreaterThanOrEqual(240);

    const lightInk = sampleRegionRgb(lightened, 60, 89, 110, 92);
    const enhInk = sampleRegionRgb(enhanced, 60, 89, 110, 92);
    expect(lightInk.luma).toBeGreaterThan(enhInk.luma);
  });

  it('generateFilterThumbnailsSync produces all 5 presets capped to thumbEdge', () => {
    const notebook = createNotebookFixture(320, 240);
    const thumbs = generateFilterThumbnailsSync({
      image: notebook,
      quad: FULL_QUAD,
      rotation: 0,
      thumbEdge: 144,
    });

    for (const key of ['enhance', 'lighten', 'bw', 'grayscale', 'original'] as const) {
      expect(thumbs[key].width).toBeLessThanOrEqual(144);
      expect(thumbs[key].height).toBeLessThanOrEqual(144);
      expect(thumbs[key].data.length).toBe(thumbs[key].width * thumbs[key].height * 4);
    }
  });

  it('applyUnsharpMask sharpens high-contrast edges identically without altering flat or sub-threshold pixels', () => {
    const w = 12;
    const h = 12;
    const src = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const v = x >= 6 ? 200 : 80;
        const p = (y * w + x) * 4;
        src[p] = v;
        src[p + 1] = v;
        src[p + 2] = v;
        src[p + 3] = 255;
      }
    }

    const out = applyUnsharpMask(src, w, h, 0.65, 6);
    // Flat interior far from edge remains unchanged
    expect(out[(5 * w + 1) * 4]).toBe(80);
    expect(out[(5 * w + 10) * 4]).toBe(200);
    // Dark side of step edge (x=5) gets pulled darker; bright side (x=6) gets pushed brighter
    // At x=5, hBlur = (80+2*80+200)/4 = 110, vBlur = 110 -> diff = -30 -> 80 + 0.65*(-30) = 60.5 -> 61
    // At x=6, hBlur = (80+2*200+200)/4 = 170, vBlur = 170 -> diff = +30 -> 200 + 0.65*(30) = 219.5 -> 220
    expect(out[(5 * w + 5) * 4]).toBe(61);
    expect(out[(5 * w + 6) * 4]).toBe(220);
  });
});
