import { extractBestQuad } from './contours';
import { detectEdgesCanny, dilate3x3, gaussianBlur5x5 } from './edges';
import { downscaleImage, rgbaToGrayscale } from './grayscale';
import {
  FALLBACK_QUAD,
  MAX_DETECT_EDGE,
  type CornerDetectionResult,
  type Quad,
  type RawImage,
} from './types';

const CONFIDENCE_THRESHOLD = 0.35;

export function detectCorners(image: RawImage): CornerDetectionResult {
  const small = downscaleImage(image, MAX_DETECT_EDGE);
  const gray = rgbaToGrayscale(small);
  const blurred = gaussianBlur5x5(gray, small.width, small.height);
  const { edges, magnitude } = detectEdgesCanny(blurred, small.width, small.height);
  const closed = dilate3x3(edges, small.width, small.height);

  const match = extractBestQuad(closed, magnitude, small.width, small.height);
  if (!match || match.confidence < CONFIDENCE_THRESHOLD) {
    return {
      quad: [
        { ...FALLBACK_QUAD[0] },
        { ...FALLBACK_QUAD[1] },
        { ...FALLBACK_QUAD[2] },
        { ...FALLBACK_QUAD[3] },
      ],
      confidence: match?.confidence ?? 0,
      usedFallback: true,
    };
  }

  const normalized: Quad = [
    { x: match.quad[0].x / small.width, y: match.quad[0].y / small.height },
    { x: match.quad[1].x / small.width, y: match.quad[1].y / small.height },
    { x: match.quad[2].x / small.width, y: match.quad[2].y / small.height },
    { x: match.quad[3].x / small.width, y: match.quad[3].y / small.height },
  ];

  return {
    quad: normalized,
    confidence: match.confidence,
    usedFallback: false,
  };
}
