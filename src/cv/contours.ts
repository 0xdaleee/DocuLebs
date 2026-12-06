import type { Point, Quad } from './types';

function cross(o: Point, a: Point, b: Point): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

/** Monotone-chain 2D convex hull returning vertices in counter-clockwise/clockwise order. */
function convexHull(points: Point[]): Point[] {
  if (points.length <= 3) return points.slice();
  const sorted = points.slice().sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
  const lower: Point[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Point[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

function pointSegmentDist(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function rdpOpen(points: Point[], epsilon: number): Point[] {
  if (points.length <= 2) return points;
  let maxDist = -1;
  let splitIdx = 0;
  const first = points[0];
  const last = points[points.length - 1];
  for (let i = 1; i < points.length - 1; i++) {
    const d = pointSegmentDist(points[i], first, last);
    if (d > maxDist) {
      maxDist = d;
      splitIdx = i;
    }
  }
  if (maxDist > epsilon) {
    const left = rdpOpen(points.slice(0, splitIdx + 1), epsilon);
    const right = rdpOpen(points.slice(splitIdx), epsilon);
    return left.slice(0, -1).concat(right);
  }
  return [first, last];
}

function simplifyClosedPolygon(hull: Point[], epsilon: number): Point[] {
  if (hull.length <= 4) return hull;
  // Split ring at the two farthest vertices for stable closed-loop simplification
  let aIdx = 0;
  let bIdx = Math.floor(hull.length / 2);
  let maxDist = -1;
  for (let i = 0; i < hull.length; i++) {
    for (let j = i + 1; j < hull.length; j++) {
      const d = Math.hypot(hull[i].x - hull[j].x, hull[i].y - hull[j].y);
      if (d > maxDist) {
        maxDist = d;
        aIdx = i;
        bIdx = j;
      }
    }
  }
  const arc1 = hull.slice(aIdx, bIdx + 1);
  const arc2 = hull.slice(bIdx).concat(hull.slice(0, aIdx + 1));
  const s1 = rdpOpen(arc1, epsilon);
  const s2 = rdpOpen(arc2, epsilon);
  return s1.slice(0, -1).concat(s2.slice(0, -1));
}

function polygonPerimeter(pts: Point[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const next = pts[(i + 1) % pts.length];
    sum += Math.hypot(next.x - pts[i].x, next.y - pts[i].y);
  }
  return sum;
}

function polygonArea(pts: Point[]): number {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const j = (i + 1) % pts.length;
    area += pts[i].x * pts[j].y - pts[j].x * pts[i].y;
  }
  return Math.abs(area) * 0.5;
}

/** Sorts 4 points clockwise in screen space: [topLeft, topRight, bottomRight, bottomLeft]. */
export function orderQuadClockwise(points: Quad): Quad {
  const cx = (points[0].x + points[1].x + points[2].x + points[3].x) / 4;
  const cy = (points[0].y + points[1].y + points[2].y + points[3].y) / 4;
  const sortedByAngle = points
    .slice()
    .sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));

  // Rotate cyclic order so the vertex minimizing (x + y) is top-left
  let tlIdx = 0;
  let minSum = Infinity;
  for (let i = 0; i < 4; i++) {
    const s = sortedByAngle[i].x + sortedByAngle[i].y;
    if (s < minSum) {
      minSum = s;
      tlIdx = i;
    }
  }

  return [
    sortedByAngle[tlIdx],
    sortedByAngle[(tlIdx + 1) % 4],
    sortedByAngle[(tlIdx + 2) % 4],
    sortedByAngle[(tlIdx + 3) % 4],
  ];
}

function interiorAnglesValid(quad: Quad): boolean {
  for (let i = 0; i < 4; i++) {
    const prev = quad[(i + 3) % 4];
    const curr = quad[i];
    const next = quad[(i + 1) % 4];
    const v1x = prev.x - curr.x;
    const v1y = prev.y - curr.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const denom = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y);
    if (denom < 1e-6) return false;
    const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / denom));
    const deg = (Math.acos(cos) * 180) / Math.PI;
    if (deg < 45 || deg > 135) return false;
  }
  return true;
}

function edgeGradientSupport(
  quad: Quad,
  magnitude: Float32Array,
  width: number,
  height: number,
): number {
  let hits = 0;
  let samples = 0;
  for (let e = 0; e < 4; e++) {
    const a = quad[e];
    const b = quad[(e + 1) % 4];
    const steps = Math.max(12, Math.round(Math.hypot(b.x - a.x, b.y - a.y) / 3));
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      const cx = Math.round(a.x + (b.x - a.x) * t);
      const cy = Math.round(a.y + (b.y - a.y) * t);
      let localMax = 0;
      for (let dy = -2; dy <= 2; dy++) {
        const py = Math.min(height - 1, Math.max(0, cy + dy));
        for (let dx = -2; dx <= 2; dx++) {
          const px = Math.min(width - 1, Math.max(0, cx + dx));
          const m = magnitude[py * width + px];
          if (m > localMax) localMax = m;
        }
      }
      if (localMax >= 24) hits++;
      samples++;
    }
  }
  return samples === 0 ? 0 : hits / samples;
}

export function extractBestQuad(
  edges: Uint8Array,
  magnitude: Float32Array,
  width: number,
  height: number,
): { quad: Quad; confidence: number } | null {
  const frameArea = width * height;
  const visited = new Uint8Array(frameArea);
  const queue = new Int32Array(frameArea);

  let best: { quad: Quad; confidence: number } | null = null;

  for (let start = 0; start < frameArea; start++) {
    if (edges[start] === 0 || visited[start]) continue;

    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    visited[start] = 1;

    const pts: Point[] = [];
    let minX = width;
    let minY = height;
    let maxX = 0;
    let maxY = 0;

    while (head < tail) {
      const idx = queue[head++];
      const x = idx % width;
      const y = (idx - x) / width;
      pts.push({ x, y });
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const nIdx = ny * width + nx;
          if (edges[nIdx] !== 0 && !visited[nIdx]) {
            visited[nIdx] = 1;
            queue[tail++] = nIdx;
          }
        }
      }
    }

    const bboxArea = (maxX - minX + 1) * (maxY - minY + 1);
    if (bboxArea / frameArea < 0.1) continue;

    const hull = convexHull(pts);
    if (hull.length < 4) continue;
    const perim = polygonPerimeter(hull);

    for (const epsFactor of [0.02, 0.03, 0.04, 0.055]) {
      const approx = simplifyClosedPolygon(hull, perim * epsFactor);
      if (approx.length !== 4) continue;

      const candidate = orderQuadClockwise([approx[0], approx[1], approx[2], approx[3]]);
      const areaRatio = polygonArea(candidate) / frameArea;
      if (areaRatio < 0.15 || areaRatio > 0.96) continue;
      if (!interiorAnglesValid(candidate)) continue;

      const support = edgeGradientSupport(candidate, magnitude, width, height);
      const confidence = Math.min(1, support * 0.7 + Math.min(1, areaRatio / 0.65) * 0.3);

      if (!best || confidence > best.confidence) {
        best = { quad: candidate, confidence };
      }
      break;
    }
  }

  return best;
}
