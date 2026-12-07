const GAUSS_5 = [1, 4, 6, 4, 1]; // sum = 16

export function gaussianBlur5x5(gray: Uint8Array, width: number, height: number): Uint8Array {
  const temp = new Float32Array(width * height);
  const out = new Uint8Array(width * height);

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let k = -2; k <= 2; k++) {
        const cx = Math.min(width - 1, Math.max(0, x + k));
        sum += gray[row + cx] * GAUSS_5[k + 2];
      }
      temp[row + x] = sum / 16;
    }
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let k = -2; k <= 2; k++) {
        const cy = Math.min(height - 1, Math.max(0, y + k));
        sum += temp[cy * width + x] * GAUSS_5[k + 2];
      }
      out[y * width + x] = Math.round(sum / 16);
    }
  }

  return out;
}

export function detectEdgesCanny(
  gray: Uint8Array,
  width: number,
  height: number,
): { edges: Uint8Array; magnitude: Float32Array } {
  const size = width * height;
  const magnitude = new Float32Array(size);
  const direction = new Uint8Array(size);

  let maxMag = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x;
      const tl = gray[idx - width - 1];
      const tc = gray[idx - width];
      const tr = gray[idx - width + 1];
      const ml = gray[idx - 1];
      const mr = gray[idx + 1];
      const bl = gray[idx + width - 1];
      const bc = gray[idx + width];
      const br = gray[idx + width + 1];

      const gx = -tl + tr - 2 * ml + 2 * mr - bl + br;
      const gy = -tl - 2 * tc - tr + bl + 2 * bc + br;
      const mag = Math.hypot(gx, gy);
      magnitude[idx] = mag;
      if (mag > maxMag) maxMag = mag;

      let angle = (Math.atan2(gy, gx) * 180) / Math.PI;
      if (angle < 0) angle += 180;
      if (angle < 22.5 || angle >= 157.5) direction[idx] = 0;
      else if (angle < 67.5) direction[idx] = 1;
      else if (angle < 112.5) direction[idx] = 2;
      else direction[idx] = 3;
    }
  }

  const edges = new Uint8Array(size);
  if (maxMag < 18) {
    return { edges, magnitude };
  }

  // Non-maximum suppression
  const suppressed = new Float32Array(size);
  let hasSuppressed = false;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x;
      const mag = magnitude[idx];
      if (mag <= 1) continue;
      let n1 = 0;
      let n2 = 0;
      switch (direction[idx]) {
        case 0:
          n1 = magnitude[idx - 1];
          n2 = magnitude[idx + 1];
          break;
        case 1:
          n1 = magnitude[idx - width - 1];
          n2 = magnitude[idx + width + 1];
          break;
        case 2:
          n1 = magnitude[idx - width];
          n2 = magnitude[idx + width];
          break;
        default:
          n1 = magnitude[idx - width + 1];
          n2 = magnitude[idx + width - 1];
          break;
      }
      if (mag >= n1 && mag >= n2) {
        suppressed[idx] = mag;
        hasSuppressed = true;
      }
    }
  }

  if (!hasSuppressed) {
    return { edges, magnitude };
  }

  // Scale threshold with maxMag while capping so high-contrast interior text never drowns out document borders
  const highThresh = Math.max(24, Math.min(200, maxMag * 0.3));
  const lowThresh = highThresh * 0.5;

  const stack: number[] = [];
  for (let i = 0; i < size; i++) {
    if (suppressed[i] >= highThresh) {
      edges[i] = 255;
      stack.push(i);
    }
  }

  while (stack.length > 0) {
    const idx = stack.pop()!;
    const x = idx % width;
    const y = (idx - x) / width;
    for (let dy = -1; dy <= 1; dy++) {
      const ny = y + dy;
      if (ny <= 0 || ny >= height - 1) continue;
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = x + dx;
        if (nx <= 0 || nx >= width - 1) continue;
        const nIdx = ny * width + nx;
        if (edges[nIdx] === 0 && suppressed[nIdx] >= lowThresh) {
          edges[nIdx] = 255;
          stack.push(nIdx);
        }
      }
    }
  }

  return { edges, magnitude };
}

export function dilate3x3(binary: Uint8Array, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height);
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      if (
        binary[row + x] ||
        binary[row + x - 1] ||
        binary[row + x + 1] ||
        binary[row - width + x] ||
        binary[row + width + x] ||
        binary[row - width + x - 1] ||
        binary[row - width + x + 1] ||
        binary[row + width + x - 1] ||
        binary[row + width + x + 1]
      ) {
        out[row + x] = 255;
      }
    }
  }
  return out;
}
