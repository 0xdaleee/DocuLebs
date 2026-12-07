import { zipSync } from 'fflate';
import { sanitizeFilename, type ExportPageAsset } from './pdfExporter';
import { yieldToMain } from './yieldToMain';

export async function exportImages(
  pages: ExportPageAsset[],
  options: { format: 'jpeg' | 'png'; baseName: string },
): Promise<{ blob: Blob; filename: string }> {
  if (pages.length === 0) {
    throw new Error('Add at least one page before exporting images.');
  }

  const ext = options.format === 'png' ? 'png' : 'jpg';
  const mime = options.format === 'png' ? 'image/png' : 'image/jpeg';
  const safeBase = sanitizeFilename(options.baseName);

  if (pages.length === 1) {
    return {
      blob: new Blob([pages[0].bytes.slice()], { type: mime }),
      filename: `${safeBase}.${ext}`,
    };
  }

  const entries: Record<string, Uint8Array> = {};
  const padWidth = Math.max(2, String(pages.length).length);
  for (let i = 0; i < pages.length; i++) {
    const num = String(i + 1).padStart(padWidth, '0');
    entries[`${safeBase}-${num}.${ext}`] = pages[i].bytes;
    await yieldToMain();
  }

  const zipped = zipSync(entries, { level: 0 });
  return {
    blob: new Blob([zipped.slice()], { type: 'application/zip' }),
    filename: `${safeBase}.zip`,
  };
}
