import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { Point, Quad, Rotation } from '../cv/types';
import type { WorkspaceMode } from '../state/sessionStore';
import styles from './CropStage.module.css';

const CORNER_LABELS = [
  'Top-left corner',
  'Top-right corner',
  'Bottom-right corner',
  'Bottom-left corner',
] as const;

/** Projects a normalized source-space point into the clockwise-rotated display space. */
export function projectToRotatedSpace(pt: Point, rotation: Rotation): Point {
  switch (rotation) {
    case 90:
      return { x: 1 - pt.y, y: pt.x };
    case 180:
      return { x: 1 - pt.x, y: 1 - pt.y };
    case 270:
      return { x: pt.y, y: 1 - pt.x };
    default:
      return pt;
  }
}

/** Inverts a normalized rotated-space point back into source image coordinates. */
export function unprojectFromRotatedSpace(pt: Point, rotation: Rotation): Point {
  switch (rotation) {
    case 90:
      return { x: pt.y, y: 1 - pt.x };
    case 180:
      return { x: 1 - pt.x, y: 1 - pt.y };
    case 270:
      return { x: 1 - pt.y, y: pt.x };
    default:
      return pt;
  }
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

interface CropStageProps {
  sourceBlob: Blob;
  quad: Quad;
  rotation: Rotation;
  mode: WorkspaceMode;
  previewUrl: string | null;
  originalPreviewUrl?: string | null;
  isComparing?: boolean;
  status?: 'processing' | 'ready' | 'error';
  errorMessage?: string;
  onQuadChange: (quad: Quad) => void;
  onRetryProcessing?: () => void;
}

/** Interactive stage for adjusting crop corners (pointer drag + 2.5x loupe / keyboard nudging) or inspecting enhanced output. */
export function CropStage({
  sourceBlob,
  quad,
  rotation,
  mode,
  previewUrl,
  originalPreviewUrl,
  isComparing,
  status = 'ready',
  errorMessage,
  onQuadChange,
  onRetryProcessing,
}: CropStageProps) {
  const hintId = useId();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const loupeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const [activeCorner, setActiveCorner] = useState<number | null>(null);
  const [docAspect, setDocAspect] = useState(1);

  useEffect(() => {
    setActiveCorner(null);
  }, [mode, sourceBlob]);

  useEffect(() => {
    if (mode !== 'crop') return;
    if (typeof URL.createObjectURL !== 'function') return;
    let cancelled = false;
    const url = URL.createObjectURL(sourceBlob);
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const swap = rotation === 90 || rotation === 270;
      const drawW = swap ? img.naturalHeight : img.naturalWidth;
      const drawH = swap ? img.naturalWidth : img.naturalHeight;
      if (drawW > 0 && drawH > 0) {
        setDocAspect(drawW / drawH);
      }
      canvas.width = drawW;
      canvas.height = drawH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.save();
      ctx.translate(drawW / 2, drawH / 2);
      ctx.rotate((rotation * Math.PI) / 180);
      ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);
      ctx.restore();
    };
    img.src = url;
    return () => {
      cancelled = true;
      if (typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(url);
      }
    };
  }, [sourceBlob, rotation, mode]);

  const projected: Quad = [
    projectToRotatedSpace(quad[0], rotation),
    projectToRotatedSpace(quad[1], rotation),
    projectToRotatedSpace(quad[2], rotation),
    projectToRotatedSpace(quad[3], rotation),
  ];

  // Draw 2.5x magnifier loupe whenever a corner is actively dragged
  useEffect(() => {
    if (activeCorner === null) return;
    const srcCanvas = canvasRef.current;
    const loupe = loupeCanvasRef.current;
    if (!srcCanvas || !loupe || srcCanvas.width === 0 || srcCanvas.height === 0) return;
    const ctx = loupe.getContext('2d');
    if (!ctx) return;
    const pt = projected[activeCorner];
    const cx = pt.x * srcCanvas.width;
    const cy = pt.y * srcCanvas.height;
    const size = 112;
    const zoom = 2.5;
    const sampleSpan = size / zoom;
    const halfSpan = sampleSpan / 2;
    const rawSx = cx - halfSpan;
    const rawSy = cy - halfSpan;
    const sx = Math.max(0, rawSx);
    const sy = Math.max(0, rawSy);
    const sx2 = Math.min(srcCanvas.width, rawSx + sampleSpan);
    const sy2 = Math.min(srcCanvas.height, rawSy + sampleSpan);
    const sw = sx2 - sx;
    const sh = sy2 - sy;

    const rootStyle = getComputedStyle(document.documentElement);
    const bg = rootStyle.getPropertyValue('--surface-elevated').trim() || '#FFFFFF';
    const accent = rootStyle.getPropertyValue('--reg-cobalt').trim() || '#0E5CAD';

    loupe.width = size;
    loupe.height = size;
    ctx.clearRect(0, 0, size, size);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, size, size);
    if (sw > 0 && sh > 0) {
      const dx = (sx - rawSx) * zoom;
      const dy = (sy - rawSy) * zoom;
      const dw = sw * zoom;
      const dh = sh * zoom;
      ctx.drawImage(srcCanvas, sx, sy, sw, sh, dx, dy, dw, dh);
    }

    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(size / 2, 0);
    ctx.lineTo(size / 2, size);
    ctx.moveTo(0, size / 2);
    ctx.lineTo(size, size / 2);
    ctx.stroke();
  }, [activeCorner, projected]);

  const updateCornerInRotatedSpace = (index: number, nextRotatedPt: Point) => {
    const clamped = { x: clamp01(nextRotatedPt.x), y: clamp01(nextRotatedPt.y) };
    const sourcePt = unprojectFromRotatedSpace(clamped, rotation);
    const nextQuad: Quad = [
      { ...quad[0] },
      { ...quad[1] },
      { ...quad[2] },
      { ...quad[3] },
    ];
    nextQuad[index] = sourcePt;
    onQuadChange(nextQuad);
  };

  const handlePointerDown = (index: number, e: ReactPointerEvent<HTMLButtonElement>) => {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setActiveCorner(index);
  };

  const handlePointerMove = (index: number, e: ReactPointerEvent<HTMLButtonElement>) => {
    if (activeCorner !== index) return;
    const frame = frameRef.current;
    if (!frame) return;
    const rect = frame.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const nx = (e.clientX - rect.left) / rect.width;
    const ny = (e.clientY - rect.top) / rect.height;
    updateCornerInRotatedSpace(index, { x: nx, y: ny });
  };

  const handleKeyDown = (index: number, e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const step = e.shiftKey ? 0.002 : 0.01;
    const cur = projected[index];
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      updateCornerInRotatedSpace(index, { x: cur.x - step, y: cur.y });
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      updateCornerInRotatedSpace(index, { x: cur.x + step, y: cur.y });
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      updateCornerInRotatedSpace(index, { x: cur.x, y: cur.y - step });
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      updateCornerInRotatedSpace(index, { x: cur.x, y: cur.y + step });
    }
  };

  if (mode === 'enhance') {
    const showingOriginal = Boolean(isComparing && originalPreviewUrl);
    const activeImgUrl = showingOriginal ? originalPreviewUrl : previewUrl;
    return (
      <div className={styles.stage}>
        <div className={styles.stageBounds}>
          {status === 'error' ? (
            <div className={styles.errorBox}>
              <p>{errorMessage ?? 'Page processing failed.'}</p>
              {onRetryProcessing ? (
                <button type="button" className={styles.retryBtn} onClick={onRetryProcessing}>
                  Retry processing
                </button>
              ) : null}
            </div>
          ) : activeImgUrl ? (
            <>
              <img
                src={activeImgUrl}
                alt={showingOriginal ? 'Original warped document preview' : 'Processed document preview'}
                className={styles.previewImg}
              />
              {showingOriginal ? (
                <span className={styles.compareBadge}>Original</span>
              ) : null}
            </>
          ) : (
            <p>Rendering preview...</p>
          )}
        </div>
      </div>
    );
  }

  const polygonPoints = projected
    .map((p) => `${(p.x * 100).toFixed(2)},${(p.y * 100).toFixed(2)}`)
    .join(' ');

  const activePt = activeCorner !== null ? projected[activeCorner] : null;
  const loupeTx = activePt ? (activePt.x < 0.15 ? '0%' : activePt.x > 0.85 ? '-100%' : '-50%') : '-50%';
  const loupeTy = activePt && activePt.y < 0.30 ? '30%' : '-130%';

  return (
    <div className={styles.stage}>
      <p id={hintId} className="visually-hidden">
        Use arrow keys to move corner, hold Shift for fine adjustment.
      </p>
      <div className={styles.stageBounds}>
        <div
          ref={frameRef}
          className={styles.frame}
          style={{ '--doc-aspect': String(docAspect) } as CSSProperties}
        >
          <canvas ref={canvasRef} className={styles.canvas} aria-label="Document crop canvas" />
          <svg
            className={styles.overlaySvg}
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <polygon className={styles.polygon} points={polygonPoints} />
          </svg>

          {projected.map((pt, i) => (
            <button
              key={CORNER_LABELS[i]}
              type="button"
              className={styles.handle}
              aria-label={CORNER_LABELS[i]}
              aria-describedby={hintId}
              style={{ left: `${pt.x * 100}%`, top: `${pt.y * 100}%` }}
              onPointerDown={(e) => handlePointerDown(i, e)}
              onPointerMove={(e) => handlePointerMove(i, e)}
              onPointerUp={() => setActiveCorner(null)}
              onPointerCancel={() => setActiveCorner(null)}
              onLostPointerCapture={() => setActiveCorner(null)}
              onKeyDown={(e) => handleKeyDown(i, e)}
            >
              <span className={styles.handleDot} aria-hidden="true" />
            </button>
          ))}

          {activePt !== null ? (
            <div
              className={styles.loupe}
              style={{
                left: `${activePt.x * 100}%`,
                top: `${activePt.y * 100}%`,
                transform: `translate(${loupeTx}, ${loupeTy})`,
              }}
              aria-hidden="true"
            >
              <canvas ref={loupeCanvasRef} className={styles.loupeCanvas} />
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
