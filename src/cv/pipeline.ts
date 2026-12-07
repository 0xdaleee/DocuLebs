import { applyFilter } from './filters';
import { warpPerspective } from './homography';
import { rotateImage } from './rotate';
import type { ProcessPageParams, RawImage } from './types';

/** Pure headless processing order: warpPerspective -> rotateImage -> applyFilter. */
export function processPageSync(params: ProcessPageParams): RawImage {
  const warped = warpPerspective(params.image, params.quad, params.maxOutputEdge);
  const rotated = rotateImage(warped, params.rotation);
  return applyFilter(rotated, params.filter);
}
