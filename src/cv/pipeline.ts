import { applyFilter } from './filters';
import { warpPerspective } from './homography';
import { rotateImage } from './rotate';
import type {
  FilterThumbnailSet,
  GenerateThumbnailsParams,
  ProcessPageParams,
  RawImage,
} from './types';

/** Pure headless processing order: warpPerspective -> rotateImage -> applyFilter. */
export function processPageSync(params: ProcessPageParams): RawImage {
  const warped = warpPerspective(params.image, params.quad, params.maxOutputEdge);
  const rotated = rotateImage(warped, params.rotation);
  return applyFilter(rotated, params.filter);
}

/** Warps + rotates once at thumbEdge (default 144px) and renders all 5 filter presets. */
export function generateFilterThumbnailsSync(params: GenerateThumbnailsParams): FilterThumbnailSet {
  const warped = warpPerspective(params.image, params.quad, params.thumbEdge);
  const base = rotateImage(warped, params.rotation);
  return {
    enhance: applyFilter(base, { preset: 'enhance', brightness: 0, contrast: 0 }),
    lighten: applyFilter(base, { preset: 'lighten', brightness: 0, contrast: 0 }),
    bw: applyFilter(base, { preset: 'bw', brightness: 0, contrast: 0 }),
    grayscale: applyFilter(base, { preset: 'grayscale', brightness: 0, contrast: 0 }),
    original: applyFilter(base, { preset: 'original', brightness: 0, contrast: 0 }),
  };
}
