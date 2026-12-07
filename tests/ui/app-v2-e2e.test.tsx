import 'fake-indexeddb/auto';
import { Blob as NodeBlob } from 'node:buffer';
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DocuLensApp } from '../../src/App';
import {
  FALLBACK_QUAD,
  MAX_SOURCE_EDGE,
  type DocumentProcessor,
  type FilterThumbnailSet,
  type RawImage,
} from '../../src/cv/types';
import { createLibraryRepository, type LibraryRepository } from '../../src/storage/libraryDb';

function createMockThumbnails(): FilterThumbnailSet {
  const thumb = (v: number): RawImage => ({
    width: 10,
    height: 15,
    data: new Uint8ClampedArray(10 * 15 * 4).fill(v),
  });
  return {
    enhance: thumb(255),
    lighten: thumb(240),
    bw: thumb(14),
    grayscale: thumb(128),
    original: thumb(200),
  };
}

// Minimal valid 1x1 PNG so exportPdf succeeds end-to-end in jsdom
const TINY_PNG = Uint8Array.from([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0,
  0, 144, 119, 83, 222, 0, 0, 0, 12, 73, 68, 65, 84, 8, 215, 99, 248, 255, 255, 63, 0, 5, 254, 2,
  254, 220, 204, 89, 231, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
]);

const originalBlobDesc = Object.getOwnPropertyDescriptor(globalThis, 'Blob');
const originalShowModalDesc = Object.getOwnPropertyDescriptor(
  HTMLDialogElement.prototype,
  'showModal',
);
const originalCloseDesc = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close');
const originalCreateObjectUrlDesc = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
const originalRevokeObjectUrlDesc = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
const originalOnLineDesc = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine');

function restoreProperty(target: object, key: string, desc: PropertyDescriptor | undefined) {
  if (desc) {
    Object.defineProperty(target, key, desc);
  } else {
    delete (target as Record<string, unknown>)[key];
  }
}

function createMockPipeline() {
  let urlCounter = 0;
  const mockProcessor: DocumentProcessor = {
    detectCorners: vi.fn(async () => ({
      quad: FALLBACK_QUAD,
      confidence: 0.9,
      usedFallback: false,
    })),
    processPage: vi.fn(async (params) => {
      const marker = params.filter.preset === 'original' ? 111 : 250;
      const w = params.maxOutputEdge === MAX_SOURCE_EDGE ? 1 : 40;
      const h = params.maxOutputEdge === MAX_SOURCE_EDGE ? 1 : 60;
      return {
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4).fill(marker),
      };
    }),
    generateFilterThumbnails: vi.fn(async () => createMockThumbnails()),
    dispose: vi.fn(),
  };

  const mockIngester = vi.fn(async (files: File[]) => ({
    imported: files.map((f, idx) => ({
      sourceBlob: new globalThis.Blob([`src-${f.name}-${idx}`], { type: 'image/jpeg' }),
      sourceWidth: 400,
      sourceHeight: 600,
      previewSourceBlob: new globalThis.Blob([`prev-${f.name}-${idx}`], { type: 'image/jpeg' }),
      previewRaw: { width: 40, height: 60, data: new Uint8ClampedArray(40 * 60 * 4).fill(240) },
    })),
    errors: [],
  }));

  const mockRawLoader = vi.fn(async () => ({
    width: 40,
    height: 60,
    data: new Uint8ClampedArray(40 * 60 * 4).fill(240),
  }));

  const mockEncoder = vi.fn(async (img: RawImage, mime: 'image/jpeg' | 'image/png') => {
    if (mime === 'image/png' || img.width === 1) {
      return new globalThis.Blob([TINY_PNG], { type: 'image/png' });
    }
    const tag = img.data[0] === 111 ? 'orig' : img.width <= 320 ? `w${img.width}` : 'proc';
    return new globalThis.Blob([TINY_PNG, tag], { type: mime });
  });

  const nextUrl = () => `blob:v2-${++urlCounter}`;

  return {
    mockProcessor,
    mockIngester,
    mockRawLoader,
    mockEncoder,
    mockDownload: vi.fn(),
    nextUrl,
  };
}

describe('DocuLens v2 E2E integration (Smart Entry, Auto-Save, Compare, Library CRUD, Degradation)', () => {
  const reposToClose: LibraryRepository[] = [];

  beforeEach(() => {
    // Use Node's native Blob so fake-indexeddb structuredClone preserves Blob prototype methods
    Object.defineProperty(globalThis, 'Blob', {
      configurable: true,
      writable: true,
      value: NodeBlob,
    });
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
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });
  });

  afterEach(async () => {
    cleanup();
    while (reposToClose.length > 0) {
      await reposToClose.pop()?.close();
    }
    restoreProperty(globalThis, 'Blob', originalBlobDesc);
    restoreProperty(HTMLDialogElement.prototype, 'showModal', originalShowModalDesc);
    restoreProperty(HTMLDialogElement.prototype, 'close', originalCloseDesc);
    restoreProperty(URL, 'createObjectURL', originalCreateObjectUrlDesc);
    restoreProperty(URL, 'revokeObjectURL', originalRevokeObjectUrlDesc);
    restoreProperty(Navigator.prototype, 'onLine', originalOnLineDesc);
    vi.restoreAllMocks();
  });

  it('routes Smart Entry (0 docs -> Workbench, auto-save -> remount -> Library -> reopen non-destructively)', async () => {
    const user = userEvent.setup();
    const repo = createLibraryRepository(`v2-smart-${Math.random()}`);
    reposToClose.push(repo);
    const pipeline = createMockPipeline();

    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn((blob: Blob) => {
        const tag = blob.size === TINY_PNG.length + 4 ? 'orig' : 'blob';
        return `${pipeline.nextUrl()}-${tag}`;
      }),
    });

    // 1. Empty repo -> Smart Entry lands on EmptyWorkbench
    const firstRender = render(
      <DocuLensApp
        libraryRepo={repo}
        processor={pipeline.mockProcessor}
        fileIngester={pipeline.mockIngester}
        rawLoader={pipeline.mockRawLoader}
        blobEncoder={pipeline.mockEncoder}
        downloadBlob={pipeline.mockDownload}
      />,
    );

    expect(await screen.findByText('Scan a document')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New scan' })).toBeNull();

    // 2. Upload photo -> auto-saves to IndexedDB and exposes editable Document title
    const fileInput = screen.getByLabelText('Choose photos') as HTMLInputElement;
    await user.upload(fileInput, new File(['img'], 'lab1.jpg', { type: 'image/jpeg' }));

    const titleInput = (await screen.findByLabelText('Document title')) as HTMLInputElement;
    expect(titleInput.value).toMatch(/^Scan \d{4}-\d{2}-\d{2}/);

    await user.clear(titleInput);
    await user.type(titleInput, 'Physics Lab 1');
    await user.click(screen.getByRole('button', { name: 'Apply crop' }));

    await waitFor(
      async () => {
        expect(screen.getByText('Saved locally')).toBeInTheDocument();
        const docs = await repo.listDocuments();
        expect(docs).toHaveLength(1);
        expect(docs[0].title).toBe('Physics Lab 1');
        expect(docs[0].coverBlob).toBeInstanceOf(Blob);
      },
      { timeout: 3000 },
    );

    // 3. Unmount and remount against SAME repo -> Smart Entry opens LibraryView directly
    firstRender.unmount();

    render(
      <DocuLensApp
        libraryRepo={repo}
        processor={pipeline.mockProcessor}
        fileIngester={pipeline.mockIngester}
        rawLoader={pipeline.mockRawLoader}
        blobEncoder={pipeline.mockEncoder}
        downloadBlob={pipeline.mockDownload}
      />,
    );

    expect(await screen.findByRole('button', { name: 'New scan' })).toBeInTheDocument();
    const docBtn = await screen.findByRole('button', { name: 'Physics Lab 1' });
    expect(docBtn.closest('article')?.querySelector('img')).not.toBeNull();

    // 4. Reopen document -> opens non-destructively in Workbench with live filter thumbs & Edit crop
    await user.click(docBtn);

    expect(await screen.findByRole('button', { name: '← Library' })).toBeInTheDocument();
    expect((screen.getByLabelText('Document title') as HTMLInputElement).value).toBe(
      'Physics Lab 1',
    );
    expect(screen.getByRole('button', { name: 'Edit crop' })).toBeInTheDocument();
    await waitFor(() => {
      const thumbImgs = document.querySelectorAll('aside label img');
      expect(thumbImgs).toHaveLength(5);
    });

    // 5. Navigate back to Library cleanly
    await user.click(screen.getByRole('button', { name: '← Library' }));
    expect(await screen.findByRole('button', { name: 'Physics Lab 1' })).toBeInTheDocument();
  });

  it('toggles Compare in enhance mode and resets isComparing on Edit crop and page switch', async () => {
    const user = userEvent.setup();
    const repo = createLibraryRepository(`v2-compare-${Math.random()}`);
    reposToClose.push(repo);
    const pipeline = createMockPipeline();

    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn((blob: Blob) => {
        // Distinguish original vs enhanced blobs cleanly via marker bytes appended by mockEncoder
        const size = blob.size;
        return size === TINY_PNG.length + 4 ? `blob:original-${pipeline.nextUrl()}` : `blob:enhanced-${pipeline.nextUrl()}`;
      }),
    });

    render(
      <DocuLensApp
        libraryRepo={repo}
        processor={pipeline.mockProcessor}
        fileIngester={pipeline.mockIngester}
        rawLoader={pipeline.mockRawLoader}
        blobEncoder={pipeline.mockEncoder}
        downloadBlob={pipeline.mockDownload}
      />,
    );

    const fileInput = (await screen.findByLabelText('Choose photos')) as HTMLInputElement;
    await user.upload(fileInput, [
      new File(['p1'], 'p1.jpg', { type: 'image/jpeg' }),
      new File(['p2'], 'p2.jpg', { type: 'image/jpeg' }),
    ]);

    await user.click(await screen.findByRole('button', { name: 'Apply crop' }));

    const compareBtn = await screen.findByRole('button', { name: 'Compare' });
    expect(compareBtn).toHaveAttribute('aria-pressed', 'false');
    await waitFor(() => {
      expect(screen.getByAltText('Processed document preview')).toBeInTheDocument();
    });

    // Wait for original preview generation to finish, then toggle Compare on
    await waitFor(() => {
      expect(pipeline.mockProcessor.processPage).toHaveBeenCalledWith(
        expect.objectContaining({
          filter: { preset: 'original', brightness: 0, contrast: 0 },
        }),
        expect.objectContaining({ cancelKey: expect.stringMatching(/^orig:/) }),
      );
    });

    await user.click(compareBtn);
    expect(compareBtn).toHaveAttribute('aria-pressed', 'true');
    const origImg = await screen.findByAltText('Original warped document preview');
    expect(origImg).toHaveAttribute('src', expect.stringContaining('blob:original-'));
    const stageBounds = origImg.parentElement!;
    expect(within(stageBounds).getByText('Original')).toBeInTheDocument();

    // Switching to Edit crop must reset isComparing back to false
    await user.click(screen.getByRole('button', { name: 'Edit crop' }));
    await user.click(screen.getByRole('button', { name: 'Apply crop' }));

    const compareAfterCrop = await screen.findByRole('button', { name: 'Compare' });
    expect(compareAfterCrop).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByAltText('Original warped document preview')).toBeNull();
    expect(
      within(screen.getByAltText('Processed document preview').parentElement!).queryByText(
        'Original',
      ),
    ).toBeNull();

    // Toggling Compare on and switching page in filmstrip must also reset isComparing to false
    await user.click(compareAfterCrop);
    expect(compareAfterCrop).toHaveAttribute('aria-pressed', 'true');
    expect(
      within(screen.getByAltText('Original warped document preview').parentElement!).getByText(
        'Original',
      ),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Select Page 1' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Compare' })).toHaveAttribute(
        'aria-pressed',
        'false',
      );
      expect(screen.queryByAltText('Original warped document preview')).toBeNull();
    });
  });

  it('supports Folder create/duplicate error/delete, Rename, Move, Duplicate, and Delete ConfirmDialog with Cancel autofocus and 0 orphan blobs', async () => {
    const user = userEvent.setup();
    const repo = createLibraryRepository(`v2-crud-${Math.random()}`);
    reposToClose.push(repo);
    const pipeline = createMockPipeline();

    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(() => pipeline.nextUrl()),
    });

    await repo.saveDocument(
      {
        id: 'doc-1',
        title: 'Receipt A',
        folderId: null,
        createdAt: 1000,
        updatedAt: 2000,
        pageCount: 1,
        coverBlobKey: 'p1:thumb',
        pages: [
          {
            id: 'p1',
            sourceBlobKey: 'p1:source',
            previewBlobKey: 'p1:preview',
            thumbBlobKey: 'p1:thumb',
            sourceWidth: 400,
            sourceHeight: 600,
            quad: FALLBACK_QUAD,
            rotation: 0,
            filter: { preset: 'enhance', brightness: 0, contrast: 0 },
          },
        ],
      },
      new Map([
        ['p1:source', new globalThis.Blob(['src'], { type: 'image/jpeg' })],
        ['p1:preview', new globalThis.Blob(['prev'], { type: 'image/jpeg' })],
        ['p1:thumb', new globalThis.Blob(['thumb'], { type: 'image/jpeg' })],
      ]),
    );

    render(
      <DocuLensApp
        libraryRepo={repo}
        processor={pipeline.mockProcessor}
        fileIngester={pipeline.mockIngester}
        rawLoader={pipeline.mockRawLoader}
        blobEncoder={pipeline.mockEncoder}
        downloadBlob={pipeline.mockDownload}
      />,
    );

    expect(await screen.findByRole('button', { name: 'Receipt A' })).toBeInTheDocument();

    // 1. Create folder + validate duplicate folder error via aria-describedby
    await user.click(screen.getByRole('button', { name: 'New folder' }));
    await user.type(screen.getByLabelText('Folder name'), 'Receipts');
    await user.click(screen.getByRole('button', { name: 'Create folder' }));
    expect(await screen.findByRole('button', { name: /^Receipts/i })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'New folder' }));
    await user.type(screen.getByLabelText('Folder name'), 'receipts');
    await user.click(screen.getByRole('button', { name: 'Create folder' }));
    const dupInput = await screen.findByLabelText('Folder name');
    expect(dupInput).toHaveAttribute('aria-invalid', 'true');
    expect(dupInput).toHaveAccessibleDescription('A folder with this name already exists.');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    // 2. Rename document
    await user.click(screen.getByRole('button', { name: 'Rename Receipt A' }));
    const renameInput = screen.getByLabelText('Document title');
    await user.clear(renameInput);
    await user.type(renameInput, 'Coffee Receipt');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('button', { name: 'Coffee Receipt' })).toBeInTheDocument();

    // 3. Move document to Receipts
    await user.click(screen.getByRole('button', { name: 'Move Coffee Receipt' }));
    const folderSelect = screen.getByLabelText('Folder') as HTMLSelectElement;
    const receiptsOption = within(folderSelect).getByRole('option', {
      name: 'Receipts',
    }) as HTMLOptionElement;
    await user.selectOptions(folderSelect, receiptsOption.value);
    await user.click(screen.getByRole('button', { name: 'Move' }));

    await waitFor(() => {
      const nav = screen.getByRole('navigation', { name: 'Folders' });
      expect(within(nav).getByRole('button', { name: /^Receipts/i })).toHaveTextContent('1');
    });

    // 4. Duplicate document -> 2 documents in library
    await user.click(screen.getByRole('button', { name: 'Duplicate Coffee Receipt' }));
    expect(await screen.findByRole('button', { name: 'Coffee Receipt (copy)' })).toBeInTheDocument();

    // 5. Delete folder -> ConfirmDialog focuses Cancel; confirm moves docs to Unfiled
    await user.click(screen.getByRole('button', { name: 'Delete folder Receipts' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /^Receipts/i })).toBeNull();
    });

    // 6. Delete both documents -> ConfirmDialog focuses Cancel; 0 blobs left in IndexedDB
    await user.click(screen.getByRole('button', { name: 'Delete Coffee Receipt' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Coffee Receipt' })).toBeNull();
    });

    await user.click(screen.getByRole('button', { name: 'Delete Coffee Receipt (copy)' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));

    await waitFor(async () => {
      expect(await screen.findByText('No saved scans yet')).toBeInTheDocument();
      expect(await repo.countBlobs()).toBe(0);
    });
  });

  it('degrades gracefully when IndexedDB boot fails or QuotaExceededError occurs, and surfaces Offline/Install UI', async () => {
    const user = userEvent.setup();
    const pipeline = createMockPipeline();

    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(() => pipeline.nextUrl()),
    });

    // 1. IndexedDB boot failure -> falls back cleanly to Workbench with alert banner
    const brokenRepo: LibraryRepository = {
      listDocuments: vi.fn().mockRejectedValue(new Error('IndexedDB blocked')),
      getDocumentWithBlobs: vi.fn(),
      saveDocument: vi.fn(),
      renameDocument: vi.fn(),
      moveDocument: vi.fn(),
      duplicateDocument: vi.fn(),
      deleteDocument: vi.fn(),
      listFolders: vi.fn().mockResolvedValue([]),
      createFolder: vi.fn(),
      renameFolder: vi.fn(),
      deleteFolder: vi.fn(),
      countBlobs: vi.fn().mockResolvedValue(0),
      close: vi.fn().mockResolvedValue(undefined),
    };

    const bootRender = render(
      <DocuLensApp
        libraryRepo={brokenRepo}
        processor={pipeline.mockProcessor}
        fileIngester={pipeline.mockIngester}
        rawLoader={pipeline.mockRawLoader}
        blobEncoder={pipeline.mockEncoder}
        downloadBlob={pipeline.mockDownload}
      />,
    );

    expect(await screen.findByText('Scan a document')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(/Local library storage is unavailable/i);
    expect(screen.queryByRole('button', { name: '← Library' })).toBeNull();
    bootRender.unmount();

    // 2. QuotaExceededError on saveDocument -> shows "Device storage is full" while export stays functional
    const quotaRepo: LibraryRepository = {
      listDocuments: vi.fn().mockResolvedValue([]),
      getDocumentWithBlobs: vi.fn(),
      saveDocument: vi.fn().mockRejectedValue(new DOMException('Full', 'QuotaExceededError')),
      renameDocument: vi.fn(),
      moveDocument: vi.fn(),
      duplicateDocument: vi.fn(),
      deleteDocument: vi.fn(),
      listFolders: vi.fn().mockResolvedValue([]),
      createFolder: vi.fn(),
      renameFolder: vi.fn(),
      deleteFolder: vi.fn(),
      countBlobs: vi.fn().mockResolvedValue(0),
      close: vi.fn().mockResolvedValue(undefined),
    };

    render(
      <DocuLensApp
        libraryRepo={quotaRepo}
        processor={pipeline.mockProcessor}
        fileIngester={pipeline.mockIngester}
        rawLoader={pipeline.mockRawLoader}
        blobEncoder={pipeline.mockEncoder}
        downloadBlob={pipeline.mockDownload}
      />,
    );

    const fileInput = (await screen.findByLabelText('Choose photos')) as HTMLInputElement;
    await user.upload(fileInput, new File(['img'], 'full.jpg', { type: 'image/jpeg' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/Device storage is full/i);

    // Unsaved guard stays active while saveStatus === 'error' and unexported changes remain
    const beforeUnloadErr = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(beforeUnloadErr);
    expect(beforeUnloadErr.defaultPrevented).toBe(true);

    // Export still works cleanly despite storage quota error!
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save PDF' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'Save PDF' }));
    await user.click(screen.getByRole('button', { name: 'Download' }));

    await waitFor(() => {
      expect(pipeline.mockDownload).toHaveBeenCalledTimes(1);
      expect(pipeline.mockProcessor.processPage).toHaveBeenCalledWith(
        expect.objectContaining({ maxOutputEdge: MAX_SOURCE_EDGE }),
      );
    });

    const afterExportUnload = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(afterExportUnload);
    expect(afterExportUnload.defaultPrevented).toBe(false);

    // 3. Offline pill & Install app button wiring
    Object.defineProperty(Navigator.prototype, 'onLine', {
      configurable: true,
      get: () => false,
    });
    fireEvent(window, new Event('offline'));
    expect(await screen.findByText('Offline — saving locally')).toBeInTheDocument();

    Object.defineProperty(Navigator.prototype, 'onLine', {
      configurable: true,
      get: () => true,
    });
    fireEvent(window, new Event('online'));
    await waitFor(() => {
      expect(screen.queryByText('Offline — saving locally')).toBeNull();
    });

    const installPrompt = vi.fn().mockResolvedValue(undefined);
    const installEvent = new Event('beforeinstallprompt', { cancelable: true }) as Event & {
      prompt: () => Promise<void>;
      userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
    };
    installEvent.prompt = installPrompt;
    installEvent.userChoice = Promise.resolve({ outcome: 'accepted' });
    fireEvent(window, installEvent);

    const installBtn = await screen.findByRole('button', { name: 'Install app' });
    await user.click(installBtn);
    expect(installPrompt).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Install app' })).toBeNull();
    });
  });

  it('works cleanly under React 19 StrictMode and isolates corrupted/missing stored page blobs', async () => {
    const user = userEvent.setup();
    const repo = createLibraryRepository(`v2-strict-${Math.random()}`);
    reposToClose.push(repo);
    const pipeline = createMockPipeline();

    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(() => pipeline.nextUrl()),
    });

    // Save a 2-page document where page 1's source blob is missing/corrupted and page 2 is intact
    await repo.saveDocument(
      {
        id: 'doc-corrupt',
        title: 'Mixed Integrity Doc',
        folderId: null,
        createdAt: 1000,
        updatedAt: 2000,
        pageCount: 2,
        coverBlobKey: 'p2:thumb',
        pages: [
          {
            id: 'p1',
            sourceBlobKey: 'p1:source',
            previewBlobKey: 'p1:preview',
            thumbBlobKey: 'p1:thumb',
            sourceWidth: 400,
            sourceHeight: 600,
            quad: FALLBACK_QUAD,
            rotation: 0,
            filter: { preset: 'enhance', brightness: 0, contrast: 0 },
          },
          {
            id: 'p2',
            sourceBlobKey: 'p2:source',
            previewBlobKey: 'p2:preview',
            thumbBlobKey: 'p2:thumb',
            sourceWidth: 400,
            sourceHeight: 600,
            quad: FALLBACK_QUAD,
            rotation: 0,
            filter: { preset: 'enhance', brightness: 0, contrast: 0 },
          },
        ],
      },
      new Map([
        ['p2:source', new globalThis.Blob(['src-2'], { type: 'image/jpeg' })],
        ['p2:preview', new globalThis.Blob(['prev-2'], { type: 'image/jpeg' })],
        ['p2:thumb', new globalThis.Blob(['thumb-2'], { type: 'image/jpeg' })],
      ]),
    );

    render(
      <StrictMode>
        <DocuLensApp
          libraryRepo={repo}
          processor={pipeline.mockProcessor}
          fileIngester={pipeline.mockIngester}
          rawLoader={pipeline.mockRawLoader}
          blobEncoder={pipeline.mockEncoder}
          downloadBlob={pipeline.mockDownload}
        />
      </StrictMode>,
    );

    // Smart Entry under StrictMode opens Library cleanly with no spurious alert
    const docBtn = await screen.findByRole('button', { name: 'Mixed Integrity Doc' });
    expect(screen.queryByRole('alert')).toBeNull();

    // Open document -> page 1 reports missing blob cleanly; page 2 renders intact
    await user.click(docBtn);
    expect(
      await screen.findByText('Saved image data is missing for this page. Delete or re-scan it.'),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Select Page 2' }));
    expect(await screen.findByAltText('Processed document preview')).toBeInTheDocument();

    // Deleting corrupted page 1 updates IndexedDB atomically
    await user.click(screen.getByRole('button', { name: 'Delete page 1' }));
    await waitFor(async () => {
      expect(screen.getByText('Saved locally')).toBeInTheDocument();
      const loaded = await repo.getDocumentWithBlobs('doc-corrupt');
      expect(loaded?.doc.pages).toHaveLength(1);
      expect(loaded?.doc.pages[0].id).toBe('p2');
    });
  });

  it('ignores stale concurrent handleOpenDocument completion without overwriting active document or leaking ObjectURLs', async () => {
    const user = userEvent.setup();
    const repo = createLibraryRepository(`v2-open-race-${Math.random()}`);
    reposToClose.push(repo);
    const pipeline = createMockPipeline();

    const createObjectUrlSpy = vi.fn(() => pipeline.nextUrl());
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: createObjectUrlSpy,
    });

    const saveSimpleDoc = async (id: string, title: string, updatedAt: number) => {
      const pageId = `${id}-p1`;
      await repo.saveDocument(
        {
          id,
          title,
          folderId: null,
          createdAt: 1000,
          updatedAt,
          pageCount: 1,
          coverBlobKey: `${pageId}:thumb`,
          pages: [
            {
              id: pageId,
              sourceBlobKey: `${pageId}:source`,
              previewBlobKey: `${pageId}:preview`,
              thumbBlobKey: `${pageId}:thumb`,
              sourceWidth: 400,
              sourceHeight: 600,
              quad: FALLBACK_QUAD,
              rotation: 0,
              filter: { preset: 'enhance', brightness: 0, contrast: 0 },
            },
          ],
        },
        new Map([
          [`${pageId}:source`, new globalThis.Blob([`src-${id}`], { type: 'image/jpeg' })],
          [`${pageId}:preview`, new globalThis.Blob([`prev-${id}`], { type: 'image/jpeg' })],
          [`${pageId}:thumb`, new globalThis.Blob([`thumb-${id}`], { type: 'image/jpeg' })],
        ]),
      );
    };

    await saveSimpleDoc('doc-a', 'Doc A', 1000);
    await saveSimpleDoc('doc-b', 'Doc B', 2000);

    const origGetDoc = repo.getDocumentWithBlobs.bind(repo);
    const loadedDocA = await origGetDoc('doc-a');
    let resolveSlowA!: (val: Awaited<ReturnType<LibraryRepository['getDocumentWithBlobs']>>) => void;
    const slowAPromise = new Promise<Awaited<ReturnType<LibraryRepository['getDocumentWithBlobs']>>>(
      (resolve) => {
        resolveSlowA = resolve;
      },
    );

    vi.spyOn(repo, 'getDocumentWithBlobs').mockImplementation((docId: string) => {
      if (docId === 'doc-a') return slowAPromise;
      return origGetDoc(docId);
    });

    render(
      <DocuLensApp
        libraryRepo={repo}
        processor={pipeline.mockProcessor}
        fileIngester={pipeline.mockIngester}
        rawLoader={pipeline.mockRawLoader}
        blobEncoder={pipeline.mockEncoder}
        downloadBlob={pipeline.mockDownload}
      />,
    );

    const docABtn = await screen.findByRole('button', { name: 'Doc A' });
    const docBBtn = await screen.findByRole('button', { name: 'Doc B' });

    // Start opening Doc A (slow), then immediately open Doc B (fast)
    await user.click(docABtn);
    await user.click(docBBtn);

    const titleInput = (await screen.findByLabelText('Document title')) as HTMLInputElement;
    expect(titleInput.value).toBe('Doc B');

    await waitFor(() => {
      expect(document.querySelectorAll('aside label img')).toHaveLength(5);
    });
    const urlCallsBeforeSlowA = createObjectUrlSpy.mock.calls.length;

    // Resolve slow Doc A later -> must NOT overwrite Doc B or allocate any ObjectURLs
    await act(async () => {
      resolveSlowA(loadedDocA);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect((screen.getByLabelText('Document title') as HTMLInputElement).value).toBe('Doc B');
    expect(createObjectUrlSpy.mock.calls.length).toBe(urlCallsBeforeSlowA);
  });

  it('aborts in-flight handleFilesSelected cleanly on Clear session and Back to Library without resurrecting pages or leaking URLs', async () => {
    const user = userEvent.setup();
    const repo = createLibraryRepository(`v2-ingest-race-${Math.random()}`);
    reposToClose.push(repo);
    const pipeline = createMockPipeline();

    const createObjectUrlSpy = vi.fn(() => pipeline.nextUrl());
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: createObjectUrlSpy,
    });

    let blockNextDetect = false;
    let resolveSlowDetect!: (val: {
      quad: typeof FALLBACK_QUAD;
      confidence: number;
      usedFallback: boolean;
    }) => void;

    vi.spyOn(pipeline.mockProcessor, 'detectCorners').mockImplementation(() => {
      if (blockNextDetect) {
        blockNextDetect = false;
        return new Promise((resolve) => {
          resolveSlowDetect = resolve;
        });
      }
      return Promise.resolve({
        quad: FALLBACK_QUAD,
        confidence: 0.9,
        usedFallback: false,
      });
    });

    render(
      <DocuLensApp
        libraryRepo={repo}
        processor={pipeline.mockProcessor}
        fileIngester={pipeline.mockIngester}
        rawLoader={pipeline.mockRawLoader}
        blobEncoder={pipeline.mockEncoder}
        downloadBlob={pipeline.mockDownload}
      />,
    );

    // 1. Add initial page so Clear session is available, wait for initial auto-save
    const initialInput = (await screen.findByLabelText('Choose photos')) as HTMLInputElement;
    await user.upload(initialInput, new File(['p1'], 'first.jpg', { type: 'image/jpeg' }));
    expect(await screen.findByText('Saved locally')).toBeInTheDocument();

    // 2. Start uploading second.jpg with slow detectCorners, then click Clear session mid-flight
    blockNextDetect = true;
    const addInput = screen.getByLabelText('Add photos') as HTMLInputElement;
    await user.upload(addInput, new File(['p2'], 'second.jpg', { type: 'image/jpeg' }));

    await waitFor(() => {
      expect(pipeline.mockProcessor.detectCorners).toHaveBeenCalledTimes(2);
    });

    await user.click(screen.getByRole('button', { name: 'Clear session' }));
    expect(await screen.findByText('Scan a document')).toBeInTheDocument();
    const urlsAfterClear = createObjectUrlSpy.mock.calls.length;

    // Resolve stale detectCorners -> must NOT resurrect page or allocate ObjectURLs
    await act(async () => {
      resolveSlowDetect({ quad: FALLBACK_QUAD, confidence: 0.9, usedFallback: false });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByText('Scan a document')).toBeInTheDocument();
    expect(screen.queryByLabelText('Document title')).toBeNull();
    expect(createObjectUrlSpy.mock.calls.length).toBe(urlsAfterClear);

    // 3. Also test Back to Library interrupting an in-flight upload
    await user.upload(
      screen.getByLabelText('Choose photos') as HTMLInputElement,
      new File(['a'], 'alpha.jpg', { type: 'image/jpeg' }),
    );
    expect(await screen.findByText('Saved locally')).toBeInTheDocument();

    blockNextDetect = true;
    await user.upload(
      screen.getByLabelText('Add photos') as HTMLInputElement,
      new File(['b'], 'beta.jpg', { type: 'image/jpeg' }),
    );
    await waitFor(() => {
      expect(pipeline.mockProcessor.detectCorners).toHaveBeenCalledTimes(4);
    });

    await user.click(screen.getByRole('button', { name: '← Library' }));
    expect(await screen.findByRole('button', { name: 'New scan' })).toBeInTheDocument();
    const urlsAfterBack = createObjectUrlSpy.mock.calls.length;

    await act(async () => {
      resolveSlowDetect({ quad: FALLBACK_QUAD, confidence: 0.9, usedFallback: false });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByRole('button', { name: 'New scan' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Document title')).toBeNull();
    expect(createObjectUrlSpy.mock.calls.length).toBe(urlsAfterBack);
    const docs = await repo.listDocuments();
    // Second doc (alpha) must still have only 1 page (beta was aborted)
    expect(docs[0].pageCount).toBe(1);
  });

  it('resets saveStatus to idle and disarms beforeunload when deleting the last page during a debounced save (both persisted and quota-failed)', async () => {
    const user = userEvent.setup();
    const repo = createLibraryRepository(`v2-empty-save-${Math.random()}`);
    reposToClose.push(repo);
    const pipeline = createMockPipeline();

    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(() => pipeline.nextUrl()),
    });

    const { unmount } = render(
      <DocuLensApp
        libraryRepo={repo}
        processor={pipeline.mockProcessor}
        fileIngester={pipeline.mockIngester}
        rawLoader={pipeline.mockRawLoader}
        blobEncoder={pipeline.mockEncoder}
        downloadBlob={pipeline.mockDownload}
      />,
    );

    const fileInput = (await screen.findByLabelText('Choose photos')) as HTMLInputElement;
    await user.upload(fileInput, new File(['p1'], 'single.jpg', { type: 'image/jpeg' }));
    expect(await screen.findByText('Saved locally')).toBeInTheDocument();

    // Trigger debounced save via title edit -> saveStatus enters 'saving' (beforeunload armed)
    const titleInput = screen.getByLabelText('Document title');
    await user.type(titleInput, 'X');
    expect(screen.getByText('Saving...')).toBeInTheDocument();
    const armedEvt = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(armedEvt);
    expect(armedEvt.defaultPrevented).toBe(true);

    // Delete the last page before debounce timer fires -> must delete doc, reset saveStatus='idle', disarm beforeunload
    await user.click(screen.getByRole('button', { name: 'Delete page 1' }));
    expect(await screen.findByText('Scan a document')).toBeInTheDocument();

    await waitFor(async () => {
      const unloadEvt = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
      window.dispatchEvent(unloadEvt);
      expect(unloadEvt.defaultPrevented).toBe(false);
      expect(await repo.listDocuments()).toHaveLength(0);
    });

    unmount();

    // Also verify when persistence failed (QuotaExceededError -> saveStatus === 'error') and last page is deleted
    const quotaRepo: LibraryRepository = {
      listDocuments: vi.fn().mockResolvedValue([]),
      getDocumentWithBlobs: vi.fn(),
      saveDocument: vi.fn().mockRejectedValue(new DOMException('Full', 'QuotaExceededError')),
      renameDocument: vi.fn(),
      moveDocument: vi.fn(),
      duplicateDocument: vi.fn(),
      deleteDocument: vi.fn().mockResolvedValue(undefined),
      listFolders: vi.fn().mockResolvedValue([]),
      createFolder: vi.fn(),
      renameFolder: vi.fn(),
      deleteFolder: vi.fn(),
      countBlobs: vi.fn().mockResolvedValue(0),
      close: vi.fn().mockResolvedValue(undefined),
    };

    render(
      <DocuLensApp
        libraryRepo={quotaRepo}
        processor={pipeline.mockProcessor}
        fileIngester={pipeline.mockIngester}
        rawLoader={pipeline.mockRawLoader}
        blobEncoder={pipeline.mockEncoder}
        downloadBlob={pipeline.mockDownload}
      />,
    );

    await user.upload(
      (await screen.findByLabelText('Choose photos')) as HTMLInputElement,
      new File(['p1'], 'quota.jpg', { type: 'image/jpeg' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(/Device storage is full/i);
    await user.type(screen.getByLabelText('Document title'), 'Y');
    await user.click(screen.getByRole('button', { name: 'Delete page 1' }));
    expect(await screen.findByText('Scan a document')).toBeInTheDocument();

    const postDeleteUnload = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(postDeleteUnload);
    expect(postDeleteUnload.defaultPrevented).toBe(false);
  });

  it('skips persisting 0-byte dummy blobs for damaged error pages, preserves diagnosis across reload, and blocks export with an actionable message', async () => {
    const user = userEvent.setup();
    const repo = createLibraryRepository(`v2-damaged-blobs-${Math.random()}`);
    reposToClose.push(repo);
    const pipeline = createMockPipeline();

    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(() => pipeline.nextUrl()),
    });

    await repo.saveDocument(
      {
        id: 'doc-dmg',
        title: 'Damaged Scan',
        folderId: null,
        createdAt: 1000,
        updatedAt: 2000,
        pageCount: 2,
        coverBlobKey: 'p2:thumb',
        pages: [
          {
            id: 'p1',
            sourceBlobKey: 'p1:source',
            previewBlobKey: 'p1:preview',
            thumbBlobKey: 'p1:thumb',
            sourceWidth: 400,
            sourceHeight: 600,
            quad: FALLBACK_QUAD,
            rotation: 0,
            filter: { preset: 'enhance', brightness: 0, contrast: 0 },
          },
          {
            id: 'p2',
            sourceBlobKey: 'p2:source',
            previewBlobKey: 'p2:preview',
            thumbBlobKey: 'p2:thumb',
            sourceWidth: 400,
            sourceHeight: 600,
            quad: FALLBACK_QUAD,
            rotation: 0,
            filter: { preset: 'enhance', brightness: 0, contrast: 0 },
          },
        ],
      },
      new Map([
        ['p2:source', new globalThis.Blob(['src-2'], { type: 'image/jpeg' })],
        ['p2:preview', new globalThis.Blob(['prev-2'], { type: 'image/jpeg' })],
        ['p2:thumb', new globalThis.Blob(['thumb-2'], { type: 'image/jpeg' })],
      ]),
    );

    const saveSpy = vi.spyOn(repo, 'saveDocument');

    const firstRender = render(
      <DocuLensApp
        libraryRepo={repo}
        processor={pipeline.mockProcessor}
        fileIngester={pipeline.mockIngester}
        rawLoader={pipeline.mockRawLoader}
        blobEncoder={pipeline.mockEncoder}
        downloadBlob={pipeline.mockDownload}
      />,
    );

    await user.click(await screen.findByRole('button', { name: 'Damaged Scan' }));
    expect(
      await screen.findByText('Saved image data is missing for this page. Delete or re-scan it.'),
    ).toBeInTheDocument();

    // 1. Export must fail early with actionable message without calling rawLoader/processPage for export
    await user.click(screen.getByRole('button', { name: 'Save PDF' }));
    await user.click(screen.getByRole('button', { name: 'Download' }));
    const dialog = screen.getByRole('dialog');
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Remove or re-scan damaged pages before exporting.',
    );
    expect(pipeline.mockDownload).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    // 2. Trigger an edit & auto-save (e.g. rename title) while damaged page p1 is still in doc -> must NOT persist 0-byte dummy blobs for p1
    const titleInput = screen.getByLabelText('Document title');
    await user.type(titleInput, ' v2');
    await waitFor(() => {
      expect(screen.getByText('Saved locally')).toBeInTheDocument();
      expect(saveSpy).toHaveBeenCalled();
    });
    const lastPutMap = saveSpy.mock.calls[saveSpy.mock.calls.length - 1][1];
    expect(lastPutMap.has('p1:source')).toBe(false);
    expect(lastPutMap.has('p1:preview')).toBe(false);
    expect(lastPutMap.has('p1:thumb')).toBe(false);
    const loadedAfterSave = await repo.getDocumentWithBlobs('doc-dmg');
    expect(loadedAfterSave?.blobs.has('p1:source')).toBe(false);

    // 3. Reload app and reopen doc -> page 1 must STILL show missing blob error (even if a 0-byte blob were in DB)
    firstRender.unmount();
    render(
      <DocuLensApp
        libraryRepo={repo}
        processor={pipeline.mockProcessor}
        fileIngester={pipeline.mockIngester}
        rawLoader={pipeline.mockRawLoader}
        blobEncoder={pipeline.mockEncoder}
        downloadBlob={pipeline.mockDownload}
      />,
    );
    await user.click(await screen.findByRole('button', { name: 'Damaged Scan v2' }));
    expect(
      await screen.findByText('Saved image data is missing for this page. Delete or re-scan it.'),
    ).toBeInTheDocument();
  });

  it('exits Compare, clears stale original preview, and passes fresh rotation when clicking Rotate 90° while comparing', async () => {
    const user = userEvent.setup();
    const repo = createLibraryRepository(`v2-rotate-compare-${Math.random()}`);
    reposToClose.push(repo);
    const pipeline = createMockPipeline();

    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn((blob: Blob) =>
        blob.size === TINY_PNG.length + 4
          ? `blob:original-${pipeline.nextUrl()}`
          : `blob:enhanced-${pipeline.nextUrl()}`,
      ),
    });

    render(
      <DocuLensApp
        libraryRepo={repo}
        processor={pipeline.mockProcessor}
        fileIngester={pipeline.mockIngester}
        rawLoader={pipeline.mockRawLoader}
        blobEncoder={pipeline.mockEncoder}
        downloadBlob={pipeline.mockDownload}
      />,
    );

    await user.upload(
      (await screen.findByLabelText('Choose photos')) as HTMLInputElement,
      new File(['p1'], 'rot.jpg', { type: 'image/jpeg' }),
    );
    await user.click(await screen.findByRole('button', { name: 'Apply crop' }));

    const compareBtn = await screen.findByRole('button', { name: 'Compare' });
    await waitFor(() => {
      expect(pipeline.mockProcessor.processPage).toHaveBeenCalledWith(
        expect.objectContaining({
          filter: { preset: 'original', brightness: 0, contrast: 0 },
          rotation: 0,
        }),
        expect.objectContaining({ cancelKey: expect.stringMatching(/^orig:/) }),
      );
    });

    await user.click(compareBtn);
    expect(compareBtn).toHaveAttribute('aria-pressed', 'true');
    const origBeforeRotate = (await screen.findByAltText('Original warped document preview')).getAttribute('src');

    // Rotate 90° while comparing -> must exit Compare, clear stale original URL, and re-render original & preview at rotation=90
    await user.click(screen.getByRole('button', { name: 'Rotate 90°' }));

    expect(compareBtn).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByAltText('Original warped document preview')).toBeNull();

    await waitFor(() => {
      expect(pipeline.mockProcessor.processPage).toHaveBeenCalledWith(
        expect.objectContaining({
          filter: { preset: 'original', brightness: 0, contrast: 0 },
          rotation: 90,
        }),
        expect.objectContaining({ cancelKey: expect.stringMatching(/^orig:/) }),
      );
    });

    await user.click(compareBtn);
    const origAfterRotate = (await screen.findByAltText('Original warped document preview')).getAttribute('src');
    expect(origAfterRotate).not.toBe(origBeforeRotate);
  });

  it('guards handleAutoDetect and handleExport across navigation/reset and refreshes Library covers when background save finishes after ← Library', async () => {
    const user = userEvent.setup();
    const repo = createLibraryRepository(`v2-async-guards-${Math.random()}`);
    reposToClose.push(repo);
    const pipeline = createMockPipeline();

    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(() => pipeline.nextUrl()),
    });

    let blockDetect = false;
    let resolveDetect!: (val: {
      quad: typeof FALLBACK_QUAD;
      confidence: number;
      usedFallback: boolean;
    }) => void;
    vi.spyOn(pipeline.mockProcessor, 'detectCorners').mockImplementation(() => {
      if (blockDetect) {
        blockDetect = false;
        return new Promise((resolve) => {
          resolveDetect = resolve;
        });
      }
      return Promise.resolve({ quad: FALLBACK_QUAD, confidence: 0.9, usedFallback: false });
    });

    let blockRender = false;
    let resolveRender!: (img: RawImage) => void;
    const origProcessPage = pipeline.mockProcessor.processPage;
    vi.spyOn(pipeline.mockProcessor, 'processPage').mockImplementation((params, opts) => {
      if (blockRender && !opts?.cancelKey?.startsWith('orig:')) {
        blockRender = false;
        return new Promise((resolve) => {
          resolveRender = resolve;
        });
      }
      return origProcessPage(params, opts);
    });

    render(
      <DocuLensApp
        libraryRepo={repo}
        processor={pipeline.mockProcessor}
        fileIngester={pipeline.mockIngester}
        rawLoader={pipeline.mockRawLoader}
        blobEncoder={pipeline.mockEncoder}
        downloadBlob={pipeline.mockDownload}
      />,
    );

    await user.upload(
      (await screen.findByLabelText('Choose photos')) as HTMLInputElement,
      new File(['p1'], 'guard.jpg', { type: 'image/jpeg' }),
    );
    expect(await screen.findByText('Saved locally')).toBeInTheDocument();

    // 1. Trigger Auto-detect with pending detectCorners, then click ← Library -> stale detectCorners must NOT announce or save
    blockDetect = true;
    await user.click(screen.getByRole('button', { name: 'Auto-detect' }));
    await waitFor(() => {
      expect(pipeline.mockProcessor.detectCorners).toHaveBeenCalledTimes(2);
    });

    await user.click(screen.getByRole('button', { name: '← Library' }));
    expect(await screen.findByRole('button', { name: 'New scan' })).toBeInTheDocument();

    await act(async () => {
      resolveDetect({ quad: FALLBACK_QUAD, confidence: 0.9, usedFallback: false });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.queryByText('Document corners updated.')).toBeNull();

    // 2. Open doc, trigger Rotate 90° with slow render, click ← Library mid-render, then finish render -> background save refreshes Library cover
    await user.click(screen.getByRole('button', { name: /^Scan /i }));
    await user.click(await screen.findByRole('button', { name: 'Edit crop' }));

    const refreshSpy = vi.spyOn(repo, 'listDocuments');
    blockRender = true;
    await user.click(screen.getByRole('button', { name: 'Rotate 90°' }));
    await user.click(screen.getByRole('button', { name: '← Library' }));
    expect(await screen.findByRole('button', { name: 'New scan' })).toBeInTheDocument();
    const callsBeforeRenderFinishes = refreshSpy.mock.calls.length;

    await act(async () => {
      resolveRender({
        width: 40,
        height: 60,
        data: new Uint8ClampedArray(40 * 60 * 4).fill(245),
      });
      await new Promise((r) => setTimeout(r, 30));
    });

    await waitFor(() => {
      expect(refreshSpy.mock.calls.length).toBeGreaterThan(callsBeforeRenderFinishes);
    });

    // 3. Reopen doc, start Export with slow MAX_SOURCE_EDGE processPage, trigger Reset/Back before completion -> must NOT downloadBlob
    await user.click(screen.getByRole('button', { name: /^Scan /i }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save PDF' })).toBeEnabled());

    blockRender = true;
    await user.click(screen.getByRole('button', { name: 'Save PDF' }));
    await user.click(screen.getByRole('button', { name: 'Download' }));
    await waitFor(() => {
      expect(pipeline.mockProcessor.processPage).toHaveBeenCalledWith(
        expect.objectContaining({ maxOutputEdge: MAX_SOURCE_EDGE }),
      );
    });

    // Click ← Library programmatically (simulate session change while export is awaiting)
    fireEvent.click(screen.getByRole('button', { name: '← Library' }));
    expect(await screen.findByRole('button', { name: 'New scan' })).toBeInTheDocument();

    await act(async () => {
      resolveRender({
        width: 1,
        height: 1,
        data: new Uint8ClampedArray(4).fill(255),
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(pipeline.mockDownload).not.toHaveBeenCalled();
  });
});
