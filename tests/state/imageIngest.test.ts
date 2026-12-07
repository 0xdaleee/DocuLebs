import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_PREVIEW_EDGE,
  MAX_SOURCE_EDGE,
  MAX_UPLOAD_BYTES,
} from '../../src/cv/types';
import {
  blobToRawImage,
  ingestImageFiles,
  rawImageToBlob,
  validateUploadFile,
} from '../../src/state/imageIngest';

function mockCanvasEnvironment() {
  const createdCanvases: Array<{ width: number; height: number }> = [];
  const origCreateElement = document.createElement.bind(document);

  vi.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
    if (tagName.toLowerCase() !== 'canvas') {
      return origCreateElement(tagName);
    }
    const canvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ({
        drawImage: vi.fn(),
        putImageData: vi.fn(),
        getImageData: vi.fn((_x: number, _y: number, w: number, h: number) => ({
          width: w,
          height: h,
          data: new Uint8ClampedArray(w * h * 4),
        })),
      })),
      toBlob: vi.fn((cb: BlobCallback, mime?: string) => {
        cb(new Blob(['encoded'], { type: mime ?? 'image/jpeg' }));
      }),
    };
    createdCanvases.push(canvas);
    return canvas as unknown as HTMLCanvasElement;
  });

  return createdCanvases;
}

describe('validateUploadFile & ingestImageFiles (Review Focus #4)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('rejects oversized files (>30 MB) and desktop HEIC files with actionable messages', () => {
    const heic = new File([new Uint8Array(10)], 'photo.heic', { type: 'image/heic' });
    expect(validateUploadFile(heic)).toMatch(/photo\.heic.*JPG, PNG, or WebP/i);

    const huge = new File([new Uint8Array(10)], 'huge.jpg', { type: 'image/jpeg' });
    Object.defineProperty(huge, 'size', { value: MAX_UPLOAD_BYTES + 1 });
    expect(validateUploadFile(huge)).toMatch(/huge\.jpg.*30 MB/i);
  });

  it('accepts JPG, PNG, and WebP files up to MAX_UPLOAD_BYTES including empty MIME with valid extension', () => {
    const jpg = new File([new Uint8Array(10)], 'scan.JPG', { type: 'image/jpeg' });
    const png = new File([new Uint8Array(10)], 'scan.png', { type: 'image/png' });
    const webp = new File([new Uint8Array(10)], 'scan.webp', { type: '' });
    Object.defineProperty(jpg, 'size', { value: MAX_UPLOAD_BYTES });

    expect(validateUploadFile(jpg)).toBeNull();
    expect(validateUploadFile(png)).toBeNull();
    expect(validateUploadFile(webp)).toBeNull();
  });

  it('skips bad/corrupt files in a multi-file batch while importing every valid photo', async () => {
    const valid1 = new File([new Uint8Array([1, 2, 3])], 'page1.jpg', { type: 'image/jpeg' });
    const badHeic = new File([new Uint8Array([4, 5])], 'bad.heic', { type: 'image/heic' });
    const corrupt = new File([new Uint8Array([9, 9])], 'broken.png', { type: 'image/png' });
    const valid2 = new File([new Uint8Array([6, 7])], 'page2.webp', { type: 'image/webp' });

    const mockDecoder = vi.fn(async (file: File) => {
      if (file.name === 'broken.png') {
        throw new Error('Decode failed');
      }
      return {
        sourceBlob: file,
        sourceWidth: 1200,
        sourceHeight: 1600,
        previewSourceBlob: file,
        previewRaw: { width: 10, height: 10, data: new Uint8ClampedArray(400) },
      };
    });

    const result = await ingestImageFiles([valid1, badHeic, corrupt, valid2], mockDecoder);
    expect(result.imported).toHaveLength(2);
    expect(result.errors).toHaveLength(2);
    expect(result.errors[0]).toContain('bad.heic');
    expect(result.errors[1]).toContain('broken.png');
  });

  it('decodes with EXIF imageOrientation from-image, caps source/preview edges, and closes ImageBitmap', async () => {
    const canvases = mockCanvasEnvironment();
    const closeMock = vi.fn();
    const createBitmapMock = vi.fn().mockResolvedValue({
      width: 4800,
      height: 3600,
      close: closeMock,
    });
    vi.stubGlobal('createImageBitmap', createBitmapMock);

    const file = new File([new Uint8Array([1, 2, 3])], 'camera.jpg', { type: 'image/jpeg' });
    const result = await ingestImageFiles([file]);

    expect(result.errors).toEqual([]);
    expect(result.imported).toHaveLength(1);
    expect(createBitmapMock).toHaveBeenCalledWith(file, { imageOrientation: 'from-image' });
    expect(closeMock).toHaveBeenCalledTimes(1);

    // 4800x3600 scaled to MAX_SOURCE_EDGE (2400) => 2400x1800
    expect(result.imported[0].sourceWidth).toBe(MAX_SOURCE_EDGE);
    expect(result.imported[0].sourceHeight).toBe(1800);
    // 4800x3600 scaled to MAX_PREVIEW_EDGE (1000) => 1000x750
    expect(result.imported[0].previewRaw.width).toBe(MAX_PREVIEW_EDGE);
    expect(result.imported[0].previewRaw.height).toBe(750);
    expect(canvases).toHaveLength(2);
  });

  it('falls back to Image element when createImageBitmap is unavailable and revokes ObjectURL', async () => {
    mockCanvasEnvironment();
    vi.stubGlobal('createImageBitmap', undefined);
    const origCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    const origRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
    const createUrlSpy = vi.fn().mockReturnValue('blob:fallback-img');
    const revokeUrlSpy = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { value: createUrlSpy, configurable: true, writable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeUrlSpy, configurable: true, writable: true });

    class MockImage {
      naturalWidth = 1000;
      naturalHeight = 2000;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal('Image', MockImage);

    try {
      const file = new File([new Uint8Array([1, 2])], 'fallback.png', { type: 'image/png' });
      const result = await ingestImageFiles([file]);

      expect(createUrlSpy).toHaveBeenCalledWith(file);
      expect(revokeUrlSpy).toHaveBeenCalledWith('blob:fallback-img');
      expect(result.imported[0].sourceWidth).toBe(1000);
      expect(result.imported[0].sourceHeight).toBe(2000);
      expect(result.imported[0].previewRaw.width).toBe(500);
      expect(result.imported[0].previewRaw.height).toBe(MAX_PREVIEW_EDGE);
    } finally {
      if (origCreate) Object.defineProperty(URL, 'createObjectURL', origCreate);
      else delete (URL as unknown as Record<string, unknown>).createObjectURL;
      if (origRevoke) Object.defineProperty(URL, 'revokeObjectURL', origRevoke);
      else delete (URL as unknown as Record<string, unknown>).revokeObjectURL;
    }
  });

  it('converts between Blob and RawImage via blobToRawImage and rawImageToBlob', async () => {
    mockCanvasEnvironment();
    const closeMock = vi.fn();
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn().mockResolvedValue({ width: 4, height: 3, close: closeMock }),
    );
    vi.stubGlobal(
      'ImageData',
      class {
        constructor(
          public data: Uint8ClampedArray,
          public width: number,
          public height: number,
        ) {}
      },
    );

    const raw = await blobToRawImage(new Blob(['img'], { type: 'image/jpeg' }));
    expect(raw.width).toBe(4);
    expect(raw.height).toBe(3);
    expect(raw.data).toHaveLength(4 * 3 * 4);
    expect(closeMock).toHaveBeenCalledTimes(1);

    const outBlob = await rawImageToBlob(raw, 'image/png', 1);
    expect(outBlob.type).toBe('image/png');
  });
});
