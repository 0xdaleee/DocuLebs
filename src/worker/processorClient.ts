import {
  ProcessingCancelledError,
  type CornerDetectionResult,
  type DocumentProcessor,
  type FilterThumbnailSet,
  type GenerateThumbnailsParams,
  type ProcessPageOptions,
  type ProcessPageParams,
  type RawImage,
} from '../cv/types';

export interface WorkerLike {
  onmessage: ((ev: MessageEvent) => void) | null;
  onerror: ((ev: ErrorEvent) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
  terminate(): void;
}

interface PendingJob {
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
  cancelKey?: string;
}

function defaultWorkerFactory(): WorkerLike {
  return new Worker(new URL('./cv.worker.ts', import.meta.url), { type: 'module' });
}

export function createWorkerProcessor(
  factory: () => WorkerLike = defaultWorkerFactory,
  timeoutMs = 15_000,
): DocumentProcessor {
  let worker: WorkerLike | null = null;
  let seq = 0;
  const pending = new Map<string, PendingJob>();
  const latestByCancelKey = new Map<string, string>();

  function rejectAll(error: Error): void {
    for (const [, job] of pending) {
      clearTimeout(job.timer);
      job.reject(error);
    }
    pending.clear();
  }

  function resetWorker(targetWorker: WorkerLike, error: Error): void {
    if (worker !== targetWorker) return;
    targetWorker.onmessage = null;
    targetWorker.onerror = null;
    targetWorker.terminate();
    worker = null;
    rejectAll(error);
  }

  function ensureWorker(): WorkerLike {
    if (worker) return worker;
    const w = factory();
    w.onmessage = (ev: MessageEvent) => {
      if (worker !== w) return;
      const msg = ev.data as { id: string; ok: boolean; result?: unknown; error?: string };
      const job = pending.get(msg.id);
      if (!job) return;
      clearTimeout(job.timer);
      pending.delete(msg.id);

      if (job.cancelKey && latestByCancelKey.get(job.cancelKey) !== msg.id) {
        job.reject(new ProcessingCancelledError(msg.id));
        return;
      }

      if (!msg.ok) {
        job.reject(new Error(msg.error ?? 'Worker processing error'));
        return;
      }
      job.resolve(msg.result);
    };

    w.onerror = (ev: ErrorEvent) => {
      if (worker !== w) return;
      resetWorker(w, new Error(`Worker crashed: ${ev.message || 'unknown error'}`));
    };

    worker = w;
    return w;
  }

  function send<T>(payload: Record<string, unknown>, transfer: Transferable[], cancelKey?: string): Promise<T> {
    const id = `job-${++seq}`;
    if (cancelKey) {
      const prevId = latestByCancelKey.get(cancelKey);
      if (prevId && pending.has(prevId)) {
        const prev = pending.get(prevId)!;
        clearTimeout(prev.timer);
        pending.delete(prevId);
        prev.reject(new ProcessingCancelledError(prevId));
      }
      latestByCancelKey.set(cancelKey, id);
    }

    const activeWorker = ensureWorker();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        resetWorker(activeWorker, new Error(`Processing timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
        cancelKey,
      });
      try {
        activeWorker.postMessage({ ...payload, id }, transfer);
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        reject(err);
      }
    });
  }

  return {
    async detectCorners(image: RawImage): Promise<CornerDetectionResult> {
      // Clone buffer so caller retains ownership of its own Uint8ClampedArray
      const copy = new Uint8ClampedArray(image.data);
      return send<CornerDetectionResult>(
        {
          type: 'detectCorners',
          width: image.width,
          height: image.height,
          buffer: copy.buffer,
        },
        [copy.buffer],
      );
    },

    async processPage(params: ProcessPageParams, options?: ProcessPageOptions): Promise<RawImage> {
      const copy = new Uint8ClampedArray(params.image.data);
      const res = await send<{ width: number; height: number; buffer: ArrayBuffer }>(
        {
          type: 'processPage',
          width: params.image.width,
          height: params.image.height,
          buffer: copy.buffer,
          quad: params.quad,
          rotation: params.rotation,
          filter: params.filter,
          maxOutputEdge: params.maxOutputEdge,
        },
        [copy.buffer],
        options?.cancelKey,
      );
      return {
        width: res.width,
        height: res.height,
        data: new Uint8ClampedArray(res.buffer),
      };
    },

    async generateFilterThumbnails(
      params: GenerateThumbnailsParams,
      options?: ProcessPageOptions,
    ): Promise<FilterThumbnailSet> {
      const copy = new Uint8ClampedArray(params.image.data);
      type SerializedImg = { width: number; height: number; buffer: ArrayBuffer };
      const res = await send<Record<keyof FilterThumbnailSet, SerializedImg>>(
        {
          type: 'generateFilterThumbnails',
          width: params.image.width,
          height: params.image.height,
          buffer: copy.buffer,
          quad: params.quad,
          rotation: params.rotation,
          thumbEdge: params.thumbEdge,
        },
        [copy.buffer],
        options?.cancelKey,
      );
      const wrap = (s: SerializedImg): RawImage => ({
        width: s.width,
        height: s.height,
        data: new Uint8ClampedArray(s.buffer),
      });
      return {
        enhance: wrap(res.enhance),
        lighten: wrap(res.lighten),
        bw: wrap(res.bw),
        grayscale: wrap(res.grayscale),
        original: wrap(res.original),
      };
    },

    dispose(): void {
      if (worker) {
        resetWorker(worker, new Error('Processor disposed'));
      } else {
        rejectAll(new Error('Processor disposed'));
      }
    },
  };
}
