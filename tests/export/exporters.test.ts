import { unzipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { exportImages } from '../../src/export/imageExporter';
import { exportPdf, sanitizeFilename, type ExportPageAsset } from '../../src/export/pdfExporter';

// Minimal valid 1x1 white PNG bytes (works in Node/jsdom without native canvas)
const TINY_PNG = Uint8Array.from([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0,
  0, 0, 144, 119, 83, 222, 0, 0, 0, 12, 73, 68, 65, 84, 8, 215, 99, 248, 255, 255, 63, 0, 5, 254,
  2, 254, 220, 204, 89, 231, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
]);

async function blobToUint8Array(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') {
    return new Uint8Array(await blob.arrayBuffer());
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read Blob'));
    reader.readAsArrayBuffer(blob);
  });
}

describe('sanitizeFilename', () => {
  it('strips invalid characters and falls back cleanly on blank names', () => {
    expect(sanitizeFilename('  My / Scan: 2026?  ')).toBe('My-Scan-2026');
    expect(sanitizeFilename('   ', 'doculens-scan')).toBe('doculens-scan');
  });
});

describe('exportPdf', () => {
  it('builds a multi-page Auto-fit PDF preserving portrait and landscape orientations (Review Focus #2)', async () => {
    const pages: ExportPageAsset[] = [
      { width: 900, height: 1600, bytes: TINY_PNG, mime: 'image/png' },
      { width: 1600, height: 900, bytes: TINY_PNG, mime: 'image/png' },
    ];

    const blob = await exportPdf(pages, { pageSize: 'auto' });
    const bytes = await blobToUint8Array(blob);
    const doc = await PDFDocument.load(bytes);

    expect(doc.getPageCount()).toBe(2);
    const p1 = doc.getPage(0).getSize();
    const p2 = doc.getPage(1).getSize();
    expect(p1.height).toBeGreaterThan(p1.width);
    expect(p2.width).toBeGreaterThan(p2.height);
  });

  it('builds standard A4 and US Letter PDFs with exact point dimensions', async () => {
    const page: ExportPageAsset = { width: 1000, height: 1400, bytes: TINY_PNG, mime: 'image/png' };

    const a4Blob = await exportPdf([page], { pageSize: 'a4' });
    const a4Doc = await PDFDocument.load(await blobToUint8Array(a4Blob));
    expect(Math.round(a4Doc.getPage(0).getSize().width)).toBe(595);
    expect(Math.round(a4Doc.getPage(0).getSize().height)).toBe(842);

    const letterBlob = await exportPdf([page], { pageSize: 'letter' });
    const letterDoc = await PDFDocument.load(await blobToUint8Array(letterBlob));
    expect(Math.round(letterDoc.getPage(0).getSize().width)).toBe(612);
    expect(Math.round(letterDoc.getPage(0).getSize().height)).toBe(792);
  });
});

describe('exportImages', () => {
  it('returns a single direct image file for 1 page and a ZIP archive for 2+ pages', async () => {
    const asset: ExportPageAsset = { width: 100, height: 100, bytes: TINY_PNG, mime: 'image/png' };

    const single = await exportImages([asset], { format: 'png', baseName: 'receipt' });
    expect(single.filename).toBe('receipt.png');
    expect(single.blob.type).toBe('image/png');

    const multi = await exportImages([asset, asset], { format: 'png', baseName: 'contract' });
    expect(multi.filename).toBe('contract.zip');
    expect(multi.blob.type).toBe('application/zip');
    const unzipped = unzipSync(await blobToUint8Array(multi.blob));
    expect(Object.keys(unzipped).sort()).toEqual(['contract-01.png', 'contract-02.png']);
  });
});
