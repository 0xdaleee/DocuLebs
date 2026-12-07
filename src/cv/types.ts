export interface Point {
  /** Normalized coordinate in [0, 1] relative to oriented source dimensions */
  x: number;
  y: number;
}

/** Ordered clockwise: [topLeft, topRight, bottomRight, bottomLeft] */
export type Quad = [Point, Point, Point, Point];

export type Rotation = 0 | 90 | 180 | 270;

export type FilterPreset = 'enhance' | 'lighten' | 'bw' | 'grayscale' | 'original';

export function normalizeFilterPreset(raw: string): FilterPreset {
  if (raw === 'magic' || raw === 'enhance') return 'enhance';
  if (raw === 'lighten' || raw === 'bw' || raw === 'grayscale' || raw === 'original') return raw;
  return 'enhance';
}

export interface FilterSettings {
  preset: FilterPreset;
  /** -50 to +50 (0 = neutral) */
  brightness: number;
  /** -50 to +50 (0 = neutral) */
  contrast: number;
}

export interface RawImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface CornerDetectionResult {
  quad: Quad;
  /** 0..1 confidence; below 0.35 triggers inset fallback */
  confidence: number;
  usedFallback: boolean;
}

export interface ProcessPageParams {
  image: RawImage;
  quad: Quad;
  rotation: Rotation;
  filter: FilterSettings;
  maxOutputEdge: number;
}

export interface GenerateThumbnailsParams {
  image: RawImage;
  quad: Quad;
  rotation: Rotation;
  thumbEdge: number;
}

export interface FilterThumbnailSet {
  enhance: RawImage;
  lighten: RawImage;
  bw: RawImage;
  grayscale: RawImage;
  original: RawImage;
}

export interface ProcessPageOptions {
  /** When provided, newer requests with the same cancelKey supersede older in-flight jobs */
  cancelKey?: string;
}

export interface DocumentProcessor {
  detectCorners(image: RawImage): Promise<CornerDetectionResult>;
  processPage(params: ProcessPageParams, options?: ProcessPageOptions): Promise<RawImage>;
  generateFilterThumbnails(
    params: GenerateThumbnailsParams,
    options?: ProcessPageOptions,
  ): Promise<FilterThumbnailSet>;
  dispose(): void;
}

export class ProcessingCancelledError extends Error {
  constructor(requestId: string) {
    super(`Processing request ${requestId} superseded`);
    this.name = 'ProcessingCancelledError';
  }
}

export const DEFAULT_FILTER_SETTINGS: FilterSettings = {
  preset: 'enhance',
  brightness: 0,
  contrast: 0,
};

export const FALLBACK_QUAD: Quad = [
  { x: 0.08, y: 0.08 },
  { x: 0.92, y: 0.08 },
  { x: 0.92, y: 0.92 },
  { x: 0.08, y: 0.92 },
];

export const FULL_QUAD: Quad = [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
];

export const MAX_SOURCE_EDGE = 2400;
export const MAX_PREVIEW_EDGE = 1000;
export const MAX_DETECT_EDGE = 512;
export const FILTER_THUMB_EDGE = 144;
export const MAX_UPLOAD_BYTES = 30 * 1024 * 1024;
