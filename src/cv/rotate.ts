import type { RawImage, Rotation } from './types';

/** Rotates an RGBA image clockwise by 0, 90, 180, or 270 degrees, transposing dimensions for 90/270. */
export function rotateImage(image: RawImage, rotation: Rotation): RawImage {
  const { width, height, data } = image;
  if (rotation === 0) {
    return { width, height, data: new Uint8ClampedArray(data) };
  }

  const swap = rotation === 90 || rotation === 270;
  const outW = swap ? height : width;
  const outH = swap ? width : height;
  const out = new Uint8ClampedArray(outW * outH * 4);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let dx = x;
      let dy = y;
      if (rotation === 90) {
        dx = height - 1 - y;
        dy = x;
      } else if (rotation === 180) {
        dx = width - 1 - x;
        dy = height - 1 - y;
      } else if (rotation === 270) {
        dx = y;
        dy = width - 1 - x;
      }
      const srcIdx = (y * width + x) * 4;
      const dstIdx = (dy * outW + dx) * 4;
      out[dstIdx] = data[srcIdx];
      out[dstIdx + 1] = data[srcIdx + 1];
      out[dstIdx + 2] = data[srcIdx + 2];
      out[dstIdx + 3] = data[srcIdx + 3];
    }
  }

  return { width: outW, height: outH, data: out };
}
