import type { Point, Quad, RawImage } from '../../src/cv/types';

export function createSolidImage(
  width: number,
  height: number,
  r: number,
  g: number,
  b: number,
): RawImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  }
  return { width, height, data };
}

function pointInConvexQuad(px: number, py: number, quad: [Point, Point, Point, Point]): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = quad[i];
    const b = quad[(i + 1) % 4];
    const cross = (b.x - a.x) * (py - a.y) - (b.y - a.y) * (px - a.x);
    if (Math.abs(cross) < 1e-6) continue;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (sign !== s) return false;
  }
  return true;
}

/** Draws a light paper quad with optional dark text bars and shadow gradient onto a dark desk. */
export function createDocumentFixture(params: {
  width: number;
  height: number;
  quad: Quad;
  bg?: [number, number, number];
  paper?: [number, number, number];
  shadowRightHalf?: boolean;
  withTextBars?: boolean;
}): RawImage {
  const {
    width,
    height,
    quad,
    bg = [34, 40, 48],
    paper = [245, 245, 242],
    shadowRightHalf = false,
    withTextBars = false,
  } = params;

  const pxQuad: [Point, Point, Point, Point] = [
    { x: quad[0].x * width, y: quad[0].y * height },
    { x: quad[1].x * width, y: quad[1].y * height },
    { x: quad[2].x * width, y: quad[2].y * height },
    { x: quad[3].x * width, y: quad[3].y * height },
  ];

  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inside = pointInConvexQuad(x + 0.5, y + 0.5, pxQuad);
      let [r, g, b] = inside ? paper : bg;

      if (inside && withTextBars) {
        const ny = y / height;
        const nx = x / width;
        const onBar =
          nx > 0.25 &&
          nx < 0.75 &&
          ((ny > 0.35 && ny < 0.39) || (ny > 0.48 && ny < 0.52) || (ny > 0.61 && ny < 0.65));
        if (onBar) {
          r = 25;
          g = 28;
          b = 32;
        }
      }

      if (shadowRightHalf && x > width * 0.5) {
        const factor = 0.52;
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
