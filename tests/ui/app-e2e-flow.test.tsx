import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DocuLensApp } from '../../src/App';
import { FALLBACK_QUAD, MAX_SOURCE_EDGE, type DocumentProcessor } from '../../src/cv/types';

// Minimal valid 1x1 PNG so exportPdf and exportImages succeed end-to-end in jsdom
const TINY_PNG = Uint8Array.from([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0,
  0, 0, 144, 119, 83, 222, 0, 0, 0, 12, 73, 68, 65, 84, 8, 215, 99, 248, 255, 255, 63, 0, 5, 254,
  2, 254, 220, 204, 89, 231, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
]);

const originalShowModalDesc = Object.getOwnPropertyDescriptor(
  HTMLDialogElement.prototype,
  'showModal',
);
const originalCloseDesc = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close');
const originalCreateObjectUrlDesc = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
const originalRevokeObjectUrlDesc = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');

function restoreProperty(target: object, key: string, desc: PropertyDescriptor | undefined) {
  if (desc) {
    Object.defineProperty(target, key, desc);
  } else {
    delete (target as Record<string, unknown>)[key];
  }
}

describe('DocuLensApp end-to-end user flow', () => {
  beforeEach(() => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      writable: true,
      value: vi.fn(function (this: HTMLDialogElement) {
        this.setAttribute('open', '');
      }),
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', {
      configurable: true,
      writable: true,
      value: vi.fn(function (this: HTMLDialogElement, val?: string) {
        if (val !== undefined) this.returnValue = val;
        this.removeAttribute('open');
        this.dispatchEvent(new Event('close'));
      }),
    });
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(() => `blob:mock-${Math.random()}`),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });
  });

  afterEach(() => {
    cleanup();
    restoreProperty(HTMLDialogElement.prototype, 'showModal', originalShowModalDesc);
    restoreProperty(HTMLDialogElement.prototype, 'close', originalCloseDesc);
    restoreProperty(URL, 'createObjectURL', originalCreateObjectUrlDesc);
    restoreProperty(URL, 'revokeObjectURL', originalRevokeObjectUrlDesc);
    vi.restoreAllMocks();
  });

  it('uploads a photo, nudges a corner, applies crop, switches filter, and downloads a PDF', async () => {
    const user = userEvent.setup();
    const mockProcessor: DocumentProcessor = {
      detectCorners: vi.fn(async () => ({
        quad: FALLBACK_QUAD,
        confidence: 0.9,
        usedFallback: false,
      })),
      processPage: vi.fn(async () => ({
        width: 40,
        height: 60,
        data: new Uint8ClampedArray(40 * 60 * 4).fill(255),
      })),
      dispose: vi.fn(),
    };

    const mockIngester = vi.fn(async (files: File[]) => ({
      imported: files.map((f) => ({
        sourceBlob: f,
        sourceWidth: 400,
        sourceHeight: 600,
        previewSourceBlob: f,
        previewRaw: { width: 40, height: 60, data: new Uint8ClampedArray(40 * 60 * 4).fill(240) },
      })),
      errors: [],
    }));

    const mockRawLoader = vi.fn(async () => ({
      width: 40,
      height: 60,
      data: new Uint8ClampedArray(40 * 60 * 4).fill(240),
    }));

    const mockEncoder = vi.fn(async () => new Blob([TINY_PNG], { type: 'image/png' }));
    const mockDownload = vi.fn();

    render(
      <DocuLensApp
        processor={mockProcessor}
        fileIngester={mockIngester}
        rawLoader={mockRawLoader}
        blobEncoder={mockEncoder}
        downloadBlob={mockDownload}
      />,
    );

    // 1. Upload a photo
    const fileInput = screen.getByLabelText('Choose photos') as HTMLInputElement;
    await user.upload(fileInput, new File(['img'], 'receipt.jpg', { type: 'image/jpeg' }));

    // 2. Nudge corner handle via keyboard and apply crop
    const tl = await screen.findByRole('button', { name: 'Top-left corner' });
    fireEvent.keyDown(tl, { key: 'ArrowRight' });
    await user.click(screen.getAllByRole('button', { name: 'Apply crop' })[0]);

    // 3. Switch filter to B&W
    await user.click(screen.getByRole('radio', { name: 'B&W' }));
    await waitFor(() => {
      expect(mockProcessor.processPage).toHaveBeenLastCalledWith(
        expect.objectContaining({
          filter: { preset: 'bw', brightness: 0, contrast: 0 },
        }),
        expect.anything(),
      );
      expect(screen.getByRole('button', { name: 'Save PDF' })).toBeEnabled();
    });

    // 4. Open Export dialog and download PDF
    await user.click(screen.getByRole('button', { name: 'Save PDF' }));
    await user.click(screen.getByRole('button', { name: 'Download' }));

    await waitFor(() => {
      expect(mockDownload).toHaveBeenCalledTimes(1);
    });
    expect(mockDownload.mock.calls[0][0]).toBeInstanceOf(Blob);
    expect((mockDownload.mock.calls[0][0] as Blob).type).toBe('application/pdf');
    expect(mockDownload.mock.calls[0][1]).toMatch(/\.pdf$/);
    expect(screen.getByRole('status')).toHaveTextContent('PDF saved');
  });

  it('handles ingest errors, multi-page reorder/rotate, ZIP export, and session reset', async () => {
    const user = userEvent.setup({ applyAccept: false });
    const mockProcessor: DocumentProcessor = {
      detectCorners: vi.fn(async () => ({
        quad: FALLBACK_QUAD,
        confidence: 0.2,
        usedFallback: true,
      })),
      processPage: vi.fn(async () => ({
        width: 40,
        height: 60,
        data: new Uint8ClampedArray(40 * 60 * 4).fill(255),
      })),
      dispose: vi.fn(),
    };

    const mockIngester = vi.fn(async (files: File[]) => ({
      imported: files
        .filter((f) => !f.name.endsWith('.heic'))
        .map((f) => ({
          sourceBlob: f,
          sourceWidth: 400,
          sourceHeight: 600,
          previewSourceBlob: f,
          previewRaw: { width: 40, height: 60, data: new Uint8ClampedArray(40 * 60 * 4).fill(240) },
        })),
      errors: files
        .filter((f) => f.name.endsWith('.heic'))
        .map((f) => `Could not open ${f.name}. Export or upload as JPG, PNG, or WebP.`),
    }));

    const mockRawLoader = vi.fn(async () => ({
      width: 40,
      height: 60,
      data: new Uint8ClampedArray(40 * 60 * 4).fill(240),
    }));

    const mockEncoder = vi.fn(async () => new Blob([TINY_PNG], { type: 'image/jpeg' }));
    const mockDownload = vi.fn();

    render(
      <DocuLensApp
        processor={mockProcessor}
        fileIngester={mockIngester}
        rawLoader={mockRawLoader}
        blobEncoder={mockEncoder}
        downloadBlob={mockDownload}
      />,
    );

    // Upload 2 valid photos + 1 unsupported HEIC
    const fileInput = screen.getByLabelText('Choose photos') as HTMLInputElement;
    await user.upload(fileInput, [
      new File(['p1'], 'page1.jpg', { type: 'image/jpeg' }),
      new File(['p2'], 'page2.jpg', { type: 'image/jpeg' }),
      new File(['bad'], 'photo.heic', { type: 'image/heic' }),
    ]);

    expect(await screen.findByRole('alert')).toHaveTextContent(/photo\.heic/i);
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).toBeNull();

    // Rotate page 1 and move page 2 left
    await user.click(screen.getByRole('button', { name: 'Rotate page 1' }));
    await user.click(screen.getByRole('button', { name: 'Move page 2 left' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Save PDF' })).toBeEnabled();
    });

    // Export multi-page JPEG -> downloads .zip
    await user.click(screen.getByRole('button', { name: 'Save PDF' }));
    await user.selectOptions(screen.getByLabelText('Format'), 'jpeg');
    await user.click(screen.getByRole('button', { name: 'Download' }));

    await waitFor(() => {
      expect(mockDownload).toHaveBeenCalledTimes(1);
    });
    expect(mockDownload.mock.calls[0][1]).toMatch(/\.zip$/);
    expect(mockProcessor.processPage).toHaveBeenCalledWith(
      expect.objectContaining({ rotation: 90, maxOutputEdge: MAX_SOURCE_EDGE }),
    );
    expect(screen.getByRole('status')).toHaveTextContent('JPEG saved');

    // Clear session returns to empty workbench
    await user.click(screen.getByRole('button', { name: 'Clear session' }));
    expect(screen.getByText('Scan a document')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Session cleared');
  });
});
