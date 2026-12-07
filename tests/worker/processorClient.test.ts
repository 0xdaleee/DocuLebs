import { describe, expect, it, vi } from 'vitest';
import { createWorkerProcessor, type WorkerLike } from '../../src/worker/processorClient';
import {
  DEFAULT_FILTER_SETTINGS,
  FULL_QUAD,
  ProcessingCancelledError,
} from '../../src/cv/types';
import { createSolidImage } from '../cv/fixtures';

class MockWorker implements WorkerLike {
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: ErrorEvent) => void) | null = null;
  posted: unknown[] = [];
  terminated = false;

  postMessage(message: unknown): void {
    this.posted.push(message);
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

  it('restarts the worker once on crash and allows subsequent requests to succeed', async () => {
    const workers: MockWorker[] = [];
    const client = createWorkerProcessor(() => {
      const w = new MockWorker();
      workers.push(w);
      return w;
    }, 5000);

    const img = createSolidImage(8, 8, 200, 200, 200);
    const failed = client.detectCorners(img);
    workers[0].emitError('Simulated OOM crash');

    await expect(failed).rejects.toThrow(/Worker crashed/);
    expect(workers[0].terminated).toBe(true);

    const retry = client.detectCorners(img);
    expect(workers).toHaveLength(2);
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

  it('rejects requests that exceed the timeout guard', async () => {
    vi.useFakeTimers();
    const worker = new MockWorker();
    const client = createWorkerProcessor(() => worker, 1000);
    const pending = client.detectCorners(createSolidImage(4, 4, 0, 0, 0));

    vi.advanceTimersByTime(1001);
    await expect(pending).rejects.toThrow(/timed out/i);
    vi.useRealTimers();
    client.dispose();
  });
});
