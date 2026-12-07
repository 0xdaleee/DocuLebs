import { PDFDocument } from 'pdf-lib';
import { yieldToMain } from './yieldToMain';

export type PdfPageSize = 'auto' | 'a4' | 'letter';
export type ExportFormat = 'pdf' | 'jpeg' | 'png';

export interface ExportPageAsset {
  width: number;
  height: number;
  bytes: Uint8Array;
  mime: 'image/jpeg' | 'image/png';
}

const A4_POINTS = { width: 595.28, height: 841.89 };
const LETTER_POINTS = { width: 612, height: 792 };
const AUTO_LONG_EDGE_PT = 841.89;
const PAGE_MARGIN_PT = 18;

export function sanitizeFilename(raw: string, fallback = 'doculens-scan'): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return cleaned.length > 0 ? cleaned : fallback;
}

export async function exportPdf(
  pages: ExportPageAsset[],
  options: { pageSize: PdfPageSize },
): Promise<Blob> {
  if (pages.length === 0) {
    throw new Error('Add at least one page before exporting PDF.');
  }

  const pdf = await PDFDocument.create();
  pdf.setCreator('DocuLens');
  pdf.setProducer('DocuLens (Client-Side)');

  for (let i = 0; i < pages.length; i++) {
    const asset = pages[i];
    const embedded =
      asset.mime === 'image/png' ? await pdf.embedPng(asset.bytes) : await pdf.embedJpg(asset.bytes);

    if (options.pageSize === 'auto') {
      const longest = Math.max(asset.width, asset.height);
      const scale = AUTO_LONG_EDGE_PT / Math.max(1, longest);
      const pageW = Math.max(72, asset.width * scale);
      const pageH = Math.max(72, asset.height * scale);
      const page = pdf.addPage([pageW, pageH]);
      page.drawImage(embedded, { x: 0, y: 0, width: pageW, height: pageH });
    } else {
      const base = options.pageSize === 'a4' ? A4_POINTS : LETTER_POINTS;
      const isLandscape = asset.width > asset.height;
      const pageW = isLandscape ? base.height : base.width;
      const pageH = isLandscape ? base.width : base.height;
      const page = pdf.addPage([pageW, pageH]);

      const availW = pageW - PAGE_MARGIN_PT * 2;
      const availH = pageH - PAGE_MARGIN_PT * 2;
      const fitScale = Math.min(availW / Math.max(1, asset.width), availH / Math.max(1, asset.height));
      const drawW = asset.width * fitScale;
      const drawH = asset.height * fitScale;
      page.drawImage(embedded, {
        x: (pageW - drawW) / 2,
        y: (pageH - drawH) / 2,
        width: drawW,
        height: drawH,
      });
    }

    await yieldToMain();
  }

  const pdfBytes = await pdf.save();
  return new Blob([pdfBytes.slice()], { type: 'application/pdf' });
}
