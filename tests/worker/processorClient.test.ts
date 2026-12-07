import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWorkerProcessor, type WorkerLike } from '../../src/worker/processorClient';
import {
  DEFAULT_FILTER_SETTINGS,
  FILTER_THUMB_EDGE,
  FULL_QUAD,
  ProcessingCancelledError,
} from '../../src/cv/types';
import { createSolidImage } from '../cv/fixtures';

class MockWorker implements WorkerLike {
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: ErrorEvent) => void) | null = null;
  posted: unknown[] = [];
  transfers: Array<Transferable[] | undefined> = [];
  terminated = false;
  throwOnPost: Error | null = null;

  postMessage(message: unknown, transfer?: Transferable[]): void {
    if (this.throwOnPost) {
      throw this.throwOnPost;
    }
    this.posted.push(message);
    this.transfers.push(transfer);
  }

  terminate(): void {
    this.terminated = true;
  }

  emitMessage(data: unknown): void {
    this.onmessage?.({ data } as MessageEvent);
  }

  emitError(message: string): void {
    this.onerror?.({ message } as ErrorEvent);
  }
}

describe('createWorkerProcessor', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('supersedes an earlier in-flight request for the same cancelKey even if responses arrive out of order (Review Focus #3)', async () => {
    const worker = new MockWorker();
    const client = createWorkerProcessor(() => worker, 5000);
    const img = createSolidImage(10, 10, 100, 100, 100);

    const req1 = client.processPage(
      { image: img, quad: FULL_QUAD, rotation: 0, filter: DEFAULT_FILTER_SETTINGS, maxOutputEdge: 1000 },
      { cancelKey: 'page-1' },
    );
    const req2 = client.processPage(
      { image: img, quad: FULL_QUAD, rotation: 0, filter: DEFAULT_FILTER_SETTINGS, maxOutputEdge: 1000 },
      { cancelKey: 'page-1' },
    );

    const [m1, m2] = worker.posted as Array<{ id: string }>;
    // Emit newer response first, then older response late
    worker.emitMessage({
      id: m2.id,
      ok: true,
      result: { width: 10, height: 10, buffer: new Uint8ClampedArray(400).fill(222).buffer },
    });
    worker.emitMessage({
      id: m1.id,
      ok: true,
      result: { width: 10, height: 10, buffer: new Uint8ClampedArray(400).fill(11).buffer },
    });

    await expect(req1).rejects.toBeInstanceOf(ProcessingCancelledError);
    const res2 = await req2;
    expect(res2.data[0]).toBe(222);
    client.dispose();
  });

  it('restarts the worker on crash, detaches handlers, and ignores stale onerror on replacement worker', async () => {
    const workers: MockWorker[] = [];
    const client = createWorkerProcessor(() => {
      const w = new MockWorker();
      workers.push(w);
      return w;
    }, 5000);

    const img = createSolidImage(8, 8, 200, 200, 200);
    const failed = client.detectCorners(img);
    const staleOnError = workers[0].onerror;
    workers[0].emitError('Simulated OOM crash');

    await expect(failed).rejects.toThrow(/Worker crashed/);
    expect(workers[0].terminated).toBe(true);
    expect(workers[0].onmessage).toBeNull();
    expect(workers[0].onerror).toBeNull();

    const retry = client.detectCorners(img);
    expect(workers).toHaveLength(2);

    // Invoking a retained stale onerror callback from workers[0] must not affect workers[1]
    staleOnError?.({ message: 'Late crash event' } as ErrorEvent);
    expect(workers[1].terminated).toBe(false);

    const msg = workers[1].posted[0] as { id: string };
    workers[1].emitMessage({
      id: msg.id,
      ok: true,
      result: { quad: FULL_QUAD, confidence: 0.9, usedFallback: false },
    });
    const res = await retry;
    expect(res.confidence).toBe(0.9);
    client.dispose();
  });

  it('terminates the timed-out worker and spawns a fresh worker on subsequent retry', async () => {
    vi.useFakeTimers();
    const workers: MockWorker[] = [];
    const client = createWorkerProcessor(() => {
      const w = new MockWorker();
      workers.push(w);
      return w;
    }, 1000);

    const img = createSolidImage(4, 4, 0, 0, 0);
    const pending = client.detectCorners(img);

    vi.advanceTimersByTime(1001);
    await expect(pending).rejects.toThrow(/timed out/i);
    expect(workers[0].terminated).toBe(true);
    expect(workers[0].onmessage).toBeNull();
    expect(workers[0].onerror).toBeNull();

    const retry = client.detectCorners(img);
    expect(workers).toHaveLength(2);
    const msg = workers[1].posted[0] as { id: string };
    workers[1].emitMessage({
      id: msg.id,
      ok: true,
      result: { quad: FULL_QUAD, confidence: 0.85, usedFallback: false },
    });
    const res = await retry;
    expect(res.confidence).toBe(0.85);
    client.dispose();
  });

  it('clones and transfers ArrayBuffer while leaving caller buffer ownership intact', async () => {
    const worker = new MockWorker();
    const client = createWorkerProcessor(() => worker, 5000);
    const img = createSolidImage(6, 6, 50, 100, 150);
    const originalBuffer = img.data.buffer;

    const p1 = client.detectCorners(img);
    const t1 = worker.transfers[0];
    expect(t1).toHaveLength(1);
    expect(t1?.[0]).toBeInstanceOf(ArrayBuffer);
    expect(t1?.[0]).not.toBe(originalBuffer);
    expect(img.data.byteLength).toBe(6 * 6 * 4);

    const m1 = worker.posted[0] as { id: string };
    worker.emitMessage({
      id: m1.id,
      ok: true,
      result: { quad: FULL_QUAD, confidence: 0.7, usedFallback: false },
    });
    await p1;

    const p2 = client.processPage({
      image: img,
      quad: FULL_QUAD,
      rotation: 0,
      filter: DEFAULT_FILTER_SETTINGS,
      maxOutputEdge: 100,
    });
    const t2 = worker.transfers[1];
    expect(t2).toHaveLength(1);
    expect(t2?.[0]).toBeInstanceOf(ArrayBuffer);
    expect(t2?.[0]).not.toBe(originalBuffer);
    expect(img.data.byteLength).toBe(6 * 6 * 4);

    const m2 = worker.posted[1] as { id: string };
    worker.emitMessage({
      id: m2.id,
      ok: true,
      result: { width: 6, height: 6, buffer: new ArrayBuffer(6 * 6 * 4) },
    });
    await p2;
    client.dispose();
  });

  it('rejects cleanly on { ok: false, error }, dispose(), and synchronous postMessage throw', async () => {
    vi.useFakeTimers();
    const worker = new MockWorker();
    const client = createWorkerProcessor(() => worker, 1000);
    const img = createSolidImage(4, 4, 10, 20, 30);

    // 1. { ok: false, error }
    const errReq = client.detectCorners(img);
    const errMsg = worker.posted[0] as { id: string };
    worker.emitMessage({ id: errMsg.id, ok: false, error: 'Bad image data' });
    await expect(errReq).rejects.toThrow('Bad image data');

    // 2. Synchronous postMessage throw cleans up timer and pending job
    worker.throwOnPost = new Error('DataCloneError');
    const throwReq = client.detectCorners(img);
    await expect(throwReq).rejects.toThrow('DataCloneError');
    worker.throwOnPost = null;
    // Advancing past timeoutMs must not terminate the worker or fail since timer was cleared
    vi.advanceTimersByTime(1500);
    expect(worker.terminated).toBe(false);

    // 3. dispose() terminates active worker, detaches handlers, and rejects pending jobs
    const inFlight = client.detectCorners(img);
    client.dispose();
    await expect(inFlight).rejects.toThrow(/Processor disposed/);
    expect(worker.terminated).toBe(true);
    expect(worker.onmessage).toBeNull();
    expect(worker.onerror).toBeNull();
  });

  it('generates and transfers all 5 filter thumbnails via generateFilterThumbnails RPC', async () => {
    const worker = new MockWorker();
    const client = createWorkerProcessor(() => worker, 5000);
    const img = createSolidImage(20, 20, 200, 200, 200);

    const promise = client.generateFilterThumbnails(
      { image: img, quad: FULL_QUAD, rotation: 0, thumbEdge: 144 },
      { cancelKey: 'thumbs:p1' },
    );

    const req = worker.posted[0] as { id: string; type: string; thumbEdge: number };
    expect(req.type).toBe('generateFilterThumbnails');
    expect(req.thumbEdge).toBe(144);
    expect(worker.transfers[0]).toHaveLength(1);
    expect(worker.transfers[0]?.[0]).toBeInstanceOf(ArrayBuffer);
    expect(worker.transfers[0]?.[0]).not.toBe(img.data.buffer);

    const makeEntry = (v: number) => ({
      width: 10,
      height: 10,
      buffer: new Uint8ClampedArray(400).fill(v).buffer,
    });
    worker.emitMessage({
      id: req.id,
      ok: true,
      result: {
        enhance: makeEntry(255),
        lighten: makeEntry(240),
        bw: makeEntry(14),
        grayscale: makeEntry(128),
        original: makeEntry(200),
      },
    });

    const thumbs = await promise;
    expect(thumbs.enhance.data[0]).toBe(255);
    expect(thumbs.lighten.data[0]).toBe(240);
    expect(thumbs.bw.data[0]).toBe(14);
    expect(thumbs.grayscale.data[0]).toBe(128);
    expect(thumbs.original.data[0]).toBe(200);
    client.dispose();
  });
});

describe('cv.worker', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('handles detectCorners, processPage with transfer list, and catches errors', async () => {
    const originalOnMessage = globalThis.onmessage;
    const postMessageMock = vi.fn();
    vi.stubGlobal('postMessage', postMessageMock);

    try {
      await import('../../src/worker/cv.worker');
      const handler = globalThis.onmessage as ((ev: MessageEvent) => void) | null;
      expect(handler).toBeTypeOf('function');

      const img = createSolidImage(8, 8, 120, 120, 120);

      // 1. detectCorners
      const detectBuf = new Uint8ClampedArray(img.data).buffer;
      handler!({
        data: { id: 'w-1', type: 'detectCorners', width: 8, height: 8, buffer: detectBuf },
      } as MessageEvent);

      expect(postMessageMock).toHaveBeenCalledTimes(1);
      const [detectRes] = postMessageMock.mock.calls[0];
      expect(detectRes.id).toBe('w-1');
      expect(detectRes.ok).toBe(true);
      expect(detectRes.result.usedFallback).toBe(true);

      // 2. processPage with transfer list
      const processBuf = new Uint8ClampedArray(img.data).buffer;
      handler!({
        data: {
          id: 'w-2',
          type: 'processPage',
          width: 8,
          height: 8,
          buffer: processBuf,
          quad: FULL_QUAD,
          rotation: 0,
          filter: DEFAULT_FILTER_SETTINGS,
          maxOutputEdge: 100,
        },
      } as MessageEvent);

      expect(postMessageMock).toHaveBeenCalledTimes(2);
      const [procRes, procTransfer] = postMessageMock.mock.calls[1];
      expect(procRes.id).toBe('w-2');
      expect(procRes.ok).toBe(true);
      expect(procRes.result.width).toBeGreaterThan(0);
      expect(procRes.result.height).toBeGreaterThan(0);
      expect(procRes.result.buffer).toBeInstanceOf(ArrayBuffer);
      expect(procTransfer).toEqual([procRes.result.buffer]);

      // 3. Error catch returning { ok: false, error }
      handler!({
        data: {
          id: 'w-3',
          type: 'processPage',
          width: 8,
          height: 8,
          buffer: new ArrayBuffer(8 * 8 * 4),
          quad: null,
          rotation: 0,
          filter: DEFAULT_FILTER_SETTINGS,
          maxOutputEdge: 100,
        },
      } as MessageEvent);

      expect(postMessageMock).toHaveBeenCalledTimes(3);
      const [errRes] = postMessageMock.mock.calls[2];
      expect(errRes.id).toBe('w-3');
      expect(errRes.ok).toBe(false);
      expect(typeof errRes.error).toBe('string');
      expect(errRes.error.length).toBeGreaterThan(0);

      // 4. generateFilterThumbnails with 5-buffer transfer list
      const thumbBuf = new Uint8ClampedArray(img.data).buffer;
      handler!({
        data: {
          id: 'w-4',
          type: 'generateFilterThumbnails',
          width: 8,
          height: 8,
          buffer: thumbBuf,
          quad: FULL_QUAD,
          rotation: 0,
          thumbEdge: FILTER_THUMB_EDGE,
        },
      } as MessageEvent);

      expect(postMessageMock).toHaveBeenCalledTimes(4);
      const [thumbRes, thumbTransfer] = postMessageMock.mock.calls[3];
      expect(thumbRes.id).toBe('w-4');
      expect(thumbRes.ok).toBe(true);
      expect(Object.keys(thumbRes.result).sort()).toEqual([
        'bw',
        'enhance',
        'grayscale',
        'lighten',
        'original',
      ]);
      for (const key of ['enhance', 'lighten', 'bw', 'grayscale', 'original'] as const) {
        expect(thumbRes.result[key].width).toBeGreaterThan(0);
        expect(thumbRes.result[key].height).toBeGreaterThan(0);
        expect(thumbRes.result[key].buffer).toBeInstanceOf(ArrayBuffer);
      }
      expect(thumbTransfer).toHaveLength(5);
      expect(new Set(thumbTransfer).size).toBe(5);
      expect(thumbTransfer).toEqual([
        thumbRes.result.enhance.buffer,
        thumbRes.result.lighten.buffer,
        thumbRes.result.bw.buffer,
        thumbRes.result.grayscale.buffer,
        thumbRes.result.original.buffer,
      ]);
    } finally {
      globalThis.onmessage = originalOnMessage;
    }
  });
});
