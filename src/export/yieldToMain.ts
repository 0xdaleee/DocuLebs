/** Yields to the browser event loop using scheduler.yield() with setTimeout(0) Safari fallback. */
export async function yieldToMain(): Promise<void> {
  const g = globalThis as typeof globalThis & {
    scheduler?: { yield?: () => Promise<void> };
  };
  if (g.scheduler && typeof g.scheduler.yield === 'function') {
    await g.scheduler.yield();
    return;
  }
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}
