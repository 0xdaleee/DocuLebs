export interface StorageUsageInfo {
  usageBytes: number;
  quotaBytes: number | null;
  formatted: string;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export async function getStorageUsage(): Promise<StorageUsageInfo | null> {
  if (typeof navigator === 'undefined' || !navigator.storage?.estimate) {
    return null;
  }
  try {
    const est = await navigator.storage.estimate();
    if (typeof est.usage !== 'number') return null;
    return {
      usageBytes: est.usage,
      quotaBytes: typeof est.quota === 'number' ? est.quota : null,
      formatted: `${formatBytes(est.usage)} stored on this device`,
    };
  } catch {
    return null;
  }
}
