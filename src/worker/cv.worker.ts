import { detectCorners } from '../cv/detectCorners';
import { generateFilterThumbnailsSync, processPageSync } from '../cv/pipeline';
import type { FilterSettings, Quad, Rotation } from '../cv/types';

export type WorkerRequest =
  | {
      id: string;
      type: 'detectCorners';
      width: number;
      height: number;
      buffer: ArrayBuffer;
    }
  | {
      id: string;
      type: 'processPage';
      width: number;
      height: number;
      buffer: ArrayBuffer;
      quad: Quad;
      rotation: Rotation;
      filter: FilterSettings;
      maxOutputEdge: number;
    }
  | {
      id: string;
      type: 'generateFilterThumbnails';
      width: number;
      height: number;
      buffer: ArrayBuffer;
      quad: Quad;
      rotation: Rotation;
      thumbEdge: number;
    };

interface WorkerGlobalLike {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

const workerScope = globalThis as unknown as WorkerGlobalLike;

workerScope.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  try {
    if (req.type === 'detectCorners') {
      const result = detectCorners({
        width: req.width,
        height: req.height,
        data: new Uint8ClampedArray(req.buffer),
      });
      workerScope.postMessage({ id: req.id, ok: true, result });
      return;
    }

    if (req.type === 'processPage') {
      const output = processPageSync({
        image: {
          width: req.width,
          height: req.height,
          data: new Uint8ClampedArray(req.buffer),
        },
        quad: req.quad,
        rotation: req.rotation,
        filter: req.filter,
        maxOutputEdge: req.maxOutputEdge,
      });
      const outBuffer = output.data.buffer;
      workerScope.postMessage(
        {
          id: req.id,
          ok: true,
          result: { width: output.width, height: output.height, buffer: outBuffer },
        },
        [outBuffer],
      );
      return;
    }

    if (req.type === 'generateFilterThumbnails') {
      const set = generateFilterThumbnailsSync({
        image: {
          width: req.width,
          height: req.height,
          data: new Uint8ClampedArray(req.buffer),
        },
        quad: req.quad,
        rotation: req.rotation,
        thumbEdge: req.thumbEdge,
      });
      const transfers: Transferable[] = [
        set.enhance.data.buffer,
        set.lighten.data.buffer,
        set.bw.data.buffer,
        set.grayscale.data.buffer,
        set.original.data.buffer,
      ];
      const serialize = (img: { width: number; height: number; data: Uint8ClampedArray }) => ({
        width: img.width,
        height: img.height,
        buffer: img.data.buffer,
      });
      workerScope.postMessage(
        {
          id: req.id,
          ok: true,
          result: {
            enhance: serialize(set.enhance),
            lighten: serialize(set.lighten),
            bw: serialize(set.bw),
            grayscale: serialize(set.grayscale),
            original: serialize(set.original),
          },
        },
        transfers,
      );
      return;
    }
  } catch (err) {
    workerScope.postMessage({
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : 'Processing failed in worker',
    });
  }
};
