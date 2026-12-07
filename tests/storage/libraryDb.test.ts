// @vitest-environment node
import 'fake-indexeddb/auto';
import { deleteDB, openDB } from 'idb';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_FILTER_SETTINGS,
  FALLBACK_QUAD,
  type FilterPreset,
} from '../../src/cv/types';
import {
  createLibraryRepository,
  formatDefaultDocTitle,
  type StoredDocument,
} from '../../src/storage/libraryDb';
import { formatBytes, getStorageUsage } from '../../src/storage/storageEstimate';

function makePage(pageId: string, preset: FilterPreset = DEFAULT_FILTER_SETTINGS.preset) {
  return {
    id: pageId,
    sourceBlobKey: `${pageId}:source`,
    previewBlobKey: `${pageId}:preview`,
    thumbBlobKey: `${pageId}:thumb`,
    sourceWidth: 800,
    sourceHeight: 1000,
    quad: FALLBACK_QUAD,
    rotation: 0 as const,
    filter: { ...DEFAULT_FILTER_SETTINGS, preset },
  };
}

function makeDoc(id: string, pageId: string, folderId: string | null = null): StoredDocument {
  return {
    id,
    title: `Doc ${id}`,
    folderId,
    createdAt: 1000,
    updatedAt: 2000,
    pageCount: 1,
    coverBlobKey: `${pageId}:thumb`,
    pages: [makePage(pageId)],
  };
}

function makeBlobs(pageId: string, prefix = pageId): Map<string, Blob> {
  return new Map<string, Blob>([
    [`${pageId}:source`, new Blob([`${prefix}-source`], { type: 'image/jpeg' })],
    [`${pageId}:preview`, new Blob([`${prefix}-preview`], { type: 'image/jpeg' })],
    [`${pageId}:thumb`, new Blob([`${prefix}-thumb`], { type: 'image/jpeg' })],
  ]);
}

describe('createLibraryRepository (Review Focus #3 & #4)', () => {
  it('saves, lists with cover thumbnails only, loads full blobs with MIME & byte fidelity, and cascades delete with zero orphan blobs', async () => {
    const repo = createLibraryRepository(`test-db-${Math.random()}`);
    const doc = makeDoc('doc-1', 'p-1');
    const blobs = makeBlobs('p-1');

    await repo.saveDocument(doc, blobs);

    const summaries = await repo.listDocuments();
    expect(summaries).toHaveLength(1);
    expect(summaries[0].title).toBe('Doc doc-1');
    expect(summaries[0].coverBlob).toBeInstanceOf(Blob);
    expect(summaries[0].coverBlob?.type).toBe('image/jpeg');
    expect(await summaries[0].coverBlob?.text()).toBe('p-1-thumb');

    const loaded = await repo.getDocumentWithBlobs('doc-1');
    expect(loaded?.doc.pages).toHaveLength(1);
    const loadedSource = loaded?.blobs.get('p-1:source');
    expect(loadedSource).toBeInstanceOf(Blob);
    expect(loadedSource?.type).toBe('image/jpeg');
    expect(await loadedSource?.text()).toBe('p-1-source');

    await repo.deleteDocument('doc-1');
    expect(await repo.listDocuments()).toHaveLength(0);
    expect(await repo.countBlobs()).toBe(0);
    await repo.close();
  });

  it('collects standalone coverBlobKey on deleteDocument and guards dbPromise against stale open failures across close/reopen', async () => {
    const dbName = `test-cover-and-race-${Math.random()}`;
    const repo = createLibraryRepository(dbName);
    const doc: StoredDocument = {
      ...makeDoc('doc-cover', 'p-cover'),
      coverBlobKey: 'custom:cover',
    };
    const blobs = makeBlobs('p-cover');
    blobs.set('custom:cover', new Blob(['custom-cover'], { type: 'image/jpeg' }));

    await repo.saveDocument(doc, blobs);
    expect(await repo.countBlobs()).toBe(4);
    await repo.deleteDocument('doc-cover');
    expect(await repo.countBlobs()).toBe(0);
    await repo.close();

    // Simulate pending openDB rejection arriving AFTER close() + new openDB() started
    const errorListeners: Array<() => void> = [];
    const fakePendingReq = {
      error: new DOMException('Stale open failed', 'AbortError'),
      onerror: null as ((ev: Event) => void) | null,
      onsuccess: null as ((ev: Event) => void) | null,
      onupgradeneeded: null as ((ev: Event) => void) | null,
      onblocked: null as ((ev: Event) => void) | null,
      addEventListener(type: string, cb: () => void) {
        if (type === 'error') errorListeners.push(cb);
      },
      removeEventListener() {},
    };
    const openSpy = vi
      .spyOn(indexedDB, 'open')
      .mockImplementationOnce(() => fakePendingReq as unknown as IDBOpenDBRequest);

    const raceRepo = createLibraryRepository(`test-race-open-${Math.random()}`);
    const firstCall = raceRepo.listDocuments();
    // close() clears dbPromise synchronously before awaiting pending open
    const closePromise = raceRepo.close();
    // Reopen immediately -> stores openPromise2 in dbPromise
    const secondCall = raceRepo.listDocuments();

    // Now reject first openDB -> must NOT clear openPromise2 from dbPromise
    const errEvt = new Event('error');
    fakePendingReq.onerror?.(errEvt);
    for (const cb of errorListeners) cb();

    await expect(firstCall).rejects.toThrow();
    await expect(closePromise).resolves.toBeUndefined();
    await expect(secondCall).resolves.toEqual([]);

    // A third call must reuse openPromise2 rather than calling indexedDB.open a 3rd time
    await expect(raceRepo.countBlobs()).resolves.toBe(0);
    expect(openSpy).toHaveBeenCalledTimes(2);
    await raceRepo.close();
    openSpy.mockRestore();
  });

  it('deep-clones blobs with MIME type and byte fidelity on duplicateDocument so deleting the copy leaves original intact', async () => {
    const repo = createLibraryRepository(`test-dup-${Math.random()}`);
    const doc = makeDoc('doc-orig', 'p-orig');
    await repo.saveDocument(doc, makeBlobs('p-orig', 'orig'));

    const copy = await repo.duplicateDocument('doc-orig');
    expect(copy.title).toBe('Doc doc-orig (copy)');
    expect(copy.id).not.toBe('doc-orig');
    expect(await repo.countBlobs()).toBe(6);

    const loadedCopy = await repo.getDocumentWithBlobs(copy.id);
    const copyPage = copy.pages[0];
    const copySource = loadedCopy?.blobs.get(copyPage.sourceBlobKey);
    expect(copySource).toBeInstanceOf(Blob);
    expect(copySource?.type).toBe('image/jpeg');
    expect(await copySource?.text()).toBe('orig-source');

    await repo.deleteDocument(copy.id);
    expect(await repo.countBlobs()).toBe(3);
    const orig = await repo.getDocumentWithBlobs('doc-orig');
    const origSource = orig?.blobs.get('p-orig:source');
    expect(origSource).toBeInstanceOf(Blob);
    expect(origSource?.type).toBe('image/jpeg');
    expect(await origSource?.text()).toBe('orig-source');

    await expect(repo.duplicateDocument('does-not-exist')).rejects.toThrow(/Document not found/i);
    await repo.close();
  });

  it('deletes removed page orphaned blobs atomically when saving a document after removing a page', async () => {
    const repo = createLibraryRepository(`test-orphan-${Math.random()}`);
    const twoPageDoc: StoredDocument = {
      id: 'doc-two',
      title: 'Two Pages',
      folderId: null,
      createdAt: 1000,
      updatedAt: 2000,
      pageCount: 2,
      coverBlobKey: 'p-a:thumb',
      pages: [makePage('p-a'), makePage('p-b')],
    };
    const allBlobs = new Map([...makeBlobs('p-a'), ...makeBlobs('p-b')]);

    await repo.saveDocument(twoPageDoc, allBlobs);
    expect(await repo.countBlobs()).toBe(6);

    const updatedDoc: StoredDocument = {
      ...twoPageDoc,
      updatedAt: 3000,
      pageCount: 1,
      pages: [twoPageDoc.pages[0]],
    };
    await repo.saveDocument(updatedDoc, new Map());

    expect(await repo.countBlobs()).toBe(3);
    const loaded = await repo.getDocumentWithBlobs('doc-two');
    expect(loaded?.doc.pages).toHaveLength(1);
    expect(loaded?.blobs.has('p-a:source')).toBe(true);
    expect(loaded?.blobs.has('p-b:source')).toBe(false);
    await repo.close();
  });

  it('enforces case-insensitive unique folders and moves documents to Unfiled on deleteFolder', async () => {
    const repo = createLibraryRepository(`test-folder-${Math.random()}`);
    const folder = await repo.createFolder('Calculus');
    await expect(repo.createFolder('calculus')).rejects.toThrow(/already exists/i);
    await expect(repo.createFolder('   ')).rejects.toThrow(/Enter a folder name/i);

    await repo.saveDocument(makeDoc('d1', 'p1', folder.id), new Map());
    await repo.deleteFolder(folder.id);

    const docs = await repo.listDocuments();
    expect(docs).toHaveLength(1);
    expect(docs[0].folderId).toBeNull();
    expect(await repo.listFolders()).toHaveLength(0);
    await repo.close();
  });

  it('supports renameDocument, moveDocument, and renameFolder with duplicate/empty validation', async () => {
    const repo = createLibraryRepository(`test-rename-move-${Math.random()}`);
    const receipts = await repo.createFolder('Receipts');
    const taxes = await repo.createFolder('Taxes');
    await repo.saveDocument(makeDoc('d-rm', 'p-rm', null), makeBlobs('p-rm'));

    await expect(repo.renameDocument('d-rm', '   ')).rejects.toThrow(/Enter a document title/i);
    await repo.renameDocument('d-rm', '  Quarterly Receipt  ');
    await repo.moveDocument('d-rm', receipts.id);

    let loaded = await repo.getDocumentWithBlobs('d-rm');
    expect(loaded?.doc.title).toBe('Quarterly Receipt');
    expect(loaded?.doc.folderId).toBe(receipts.id);

    await repo.moveDocument('d-rm', null);
    loaded = await repo.getDocumentWithBlobs('d-rm');
    expect(loaded?.doc.folderId).toBeNull();

    await expect(repo.renameFolder(receipts.id, '  ')).rejects.toThrow(/Enter a folder name/i);
    await expect(repo.renameFolder(receipts.id, 'TAXES')).rejects.toThrow(/already exists/i);
    await repo.renameFolder(receipts.id, 'receipts');
    await repo.renameFolder(taxes.id, 'Tax 2026');

    const folders = await repo.listFolders();
    expect(folders.map((f) => f.name)).toEqual(['receipts', 'Tax 2026']);
    await repo.close();
  });

  it('normalizes legacy magic filter preset to enhance on save and load', async () => {
    const repo = createLibraryRepository(`test-legacy-${Math.random()}`);
    const doc = makeDoc('doc-legacy', 'p-legacy');
    doc.pages[0].filter.preset = 'magic' as unknown as FilterPreset;

    await repo.saveDocument(doc, makeBlobs('p-legacy'));

    const summaries = await repo.listDocuments();
    expect(summaries[0].pages[0].filter.preset).toBe('enhance');

    const loaded = await repo.getDocumentWithBlobs('doc-legacy');
    expect(loaded?.doc.pages[0].filter.preset).toBe('enhance');
    await repo.close();
  });

  it('rejects cleanly when indexedDB is undefined', async () => {
    vi.stubGlobal('indexedDB', undefined);
    try {
      const repo = createLibraryRepository(`test-unavail-${Math.random()}`);
      await expect(repo.listDocuments()).rejects.toThrow(/IndexedDB unavailable/i);
      await expect(repo.createFolder('Notes')).rejects.toThrow(/IndexedDB unavailable/i);
      await repo.close();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('recovers cleanly when indexedDB.open fails asynchronously or synchronously, and close() resolves without throwing', async () => {
    const dbName = `test-open-fail-${Math.random()}`;
    const higherVersionDb = await openDB(dbName, 2);
    higherVersionDb.close();

    const repo = createLibraryRepository(dbName);

    // First call: asynchronous IDBOpenDBRequest VersionError rejection
    await expect(repo.listDocuments()).rejects.toThrow();
    await expect(repo.close()).resolves.toBeUndefined();

    await deleteDB(dbName);

    // Second call: synchronous indexedDB.open throw
    const syncSpy = vi.spyOn(indexedDB, 'open').mockImplementationOnce(() => {
      throw new Error('Sync open denied');
    });

    await expect(repo.listDocuments()).rejects.toThrow(/Sync open denied/i);
    await expect(repo.close()).resolves.toBeUndefined();
    syncSpy.mockRestore();

    // Subsequent retry after restoring indexedDB.open succeeds
    await expect(repo.listDocuments()).resolves.toEqual([]);
    await repo.saveDocument(makeDoc('d-retry', 'p-retry'), makeBlobs('p-retry'));
    expect(await repo.listDocuments()).toHaveLength(1);
    await repo.close();
  });

  it('formats default document titles and storage byte usage readably', async () => {
    expect(formatDefaultDocTitle(new Date(2026, 2, 5, 9, 4))).toBe('Scan 2026-03-05 09:04');

    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(14.2 * 1024 * 1024)).toBe('14.2 MB');
    expect(formatBytes(2.5 * 1024 * 1024 * 1024)).toBe('2.50 GB');
    expect(formatBytes(-1)).toBe('0 B');

    vi.stubGlobal('navigator', {
      storage: {
        estimate: vi.fn().mockResolvedValue({ usage: 1536, quota: 1024 * 1024 }),
      },
    });
    try {
      const info = await getStorageUsage();
      expect(info).toEqual({
        usageBytes: 1536,
        quotaBytes: 1024 * 1024,
        formatted: '1.5 KB stored on this device',
      });
    } finally {
      vi.unstubAllGlobals();
    }

    vi.stubGlobal('navigator', {});
    try {
      expect(await getStorageUsage()).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
