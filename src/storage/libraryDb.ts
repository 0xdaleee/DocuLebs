import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import {
  normalizeFilterPreset,
  type FilterSettings,
  type Quad,
  type Rotation,
} from '../cv/types';

export interface StoredPageMeta {
  id: string;
  sourceBlobKey: string;
  previewBlobKey: string;
  thumbBlobKey: string;
  sourceWidth: number;
  sourceHeight: number;
  quad: Quad;
  rotation: Rotation;
  filter: FilterSettings;
}

export interface StoredDocument {
  id: string;
  title: string;
  folderId: string | null;
  createdAt: number;
  updatedAt: number;
  pageCount: number;
  coverBlobKey: string | null;
  pages: StoredPageMeta[];
}

export interface StoredFolder {
  id: string;
  name: string;
  createdAt: number;
}

export interface DocumentSummary extends StoredDocument {
  coverBlob: Blob | null;
}

export interface LoadedDocument {
  doc: StoredDocument;
  blobs: Map<string, Blob>;
}

interface DocuLensDbSchema extends DBSchema {
  documents: {
    key: string;
    value: StoredDocument;
    indexes: { byUpdatedAt: number };
  };
  folders: {
    key: string;
    value: StoredFolder;
  };
  blobs: {
    key: string;
    value: { key: string; blob: Blob };
  };
}

export interface LibraryRepository {
  listDocuments(): Promise<DocumentSummary[]>;
  getDocumentWithBlobs(docId: string): Promise<LoadedDocument | null>;
  saveDocument(doc: StoredDocument, blobsToPut: Map<string, Blob>): Promise<void>;
  renameDocument(docId: string, title: string): Promise<void>;
  moveDocument(docId: string, folderId: string | null): Promise<void>;
  duplicateDocument(docId: string): Promise<StoredDocument>;
  deleteDocument(docId: string): Promise<void>;
  listFolders(): Promise<StoredFolder[]>;
  createFolder(name: string): Promise<StoredFolder>;
  renameFolder(folderId: string, name: string): Promise<void>;
  deleteFolder(folderId: string): Promise<void>;
  countBlobs(): Promise<number>;
  close(): Promise<void>;
}

export function formatDefaultDocTitle(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `Scan ${y}-${m}-${d} ${hh}:${mm}`;
}

function collectBlobKeys(doc: StoredDocument): Set<string> {
  const keys = new Set<string>();
  if (doc.coverBlobKey) keys.add(doc.coverBlobKey);
  for (const p of doc.pages) {
    keys.add(p.sourceBlobKey);
    keys.add(p.previewBlobKey);
    keys.add(p.thumbBlobKey);
  }
  return keys;
}

function normalizeDoc(doc: StoredDocument): StoredDocument {
  return {
    ...doc,
    pages: doc.pages.map((p) => ({
      ...p,
      filter: {
        ...p.filter,
        preset: normalizeFilterPreset(p.filter.preset),
      },
    })),
  };
}

export function createLibraryRepository(dbName = 'doculens-library'): LibraryRepository {
  let dbPromise: Promise<IDBPDatabase<DocuLensDbSchema>> | null = null;

  function getDb(): Promise<IDBPDatabase<DocuLensDbSchema>> {
    if (!dbPromise) {
      if (typeof indexedDB === 'undefined') {
        return Promise.reject(new Error('IndexedDB unavailable'));
      }
      try {
        let openPromise: Promise<IDBPDatabase<DocuLensDbSchema>>;
        openPromise = openDB<DocuLensDbSchema>(dbName, 1, {
          upgrade(db) {
            const docStore = db.createObjectStore('documents', { keyPath: 'id' });
            docStore.createIndex('byUpdatedAt', 'updatedAt');
            db.createObjectStore('folders', { keyPath: 'id' });
            db.createObjectStore('blobs', { keyPath: 'key' });
          },
        }).catch((err) => {
          if (dbPromise === openPromise) {
            dbPromise = null;
          }
          throw err;
        });
        dbPromise = openPromise;
      } catch (err) {
        dbPromise = null;
        return Promise.reject(err);
      }
    }
    return dbPromise;
  }

  return {
    async listDocuments(): Promise<DocumentSummary[]> {
      const db = await getDb();
      const tx = db.transaction(['documents', 'blobs'], 'readonly');
      const docs = await tx.objectStore('documents').index('byUpdatedAt').getAll();
      docs.reverse(); // newest first
      const blobStore = tx.objectStore('blobs');
      const summaries: DocumentSummary[] = [];
      for (const rawDoc of docs) {
        const doc = normalizeDoc(rawDoc);
        const coverEntry = doc.coverBlobKey ? await blobStore.get(doc.coverBlobKey) : undefined;
        summaries.push({ ...doc, coverBlob: coverEntry?.blob ?? null });
      }
      await tx.done;
      return summaries;
    },

    async getDocumentWithBlobs(docId: string): Promise<LoadedDocument | null> {
      const db = await getDb();
      const tx = db.transaction(['documents', 'blobs'], 'readonly');
      const rawDoc = await tx.objectStore('documents').get(docId);
      if (!rawDoc) {
        await tx.done;
        return null;
      }
      const doc = normalizeDoc(rawDoc);
      const blobStore = tx.objectStore('blobs');
      const blobs = new Map<string, Blob>();
      for (const key of collectBlobKeys(doc)) {
        const entry = await blobStore.get(key);
        if (entry?.blob) blobs.set(key, entry.blob);
      }
      await tx.done;
      return { doc, blobs };
    },

    async saveDocument(doc: StoredDocument, blobsToPut: Map<string, Blob>): Promise<void> {
      const db = await getDb();
      const tx = db.transaction(['documents', 'blobs'], 'readwrite');
      const docStore = tx.objectStore('documents');
      const blobStore = tx.objectStore('blobs');

      const existing = await docStore.get(doc.id);
      if (existing) {
        const nextKeys = collectBlobKeys(doc);
        for (const oldKey of collectBlobKeys(existing)) {
          if (!nextKeys.has(oldKey)) {
            await blobStore.delete(oldKey);
          }
        }
      }

      for (const [key, blob] of blobsToPut) {
        await blobStore.put({ key, blob });
      }
      await docStore.put(normalizeDoc(doc));
      await tx.done;
    },

    async renameDocument(docId: string, title: string): Promise<void> {
      const clean = title.trim();
      if (!clean) throw new Error('Enter a document title.');
      const db = await getDb();
      const tx = db.transaction('documents', 'readwrite');
      const doc = await tx.store.get(docId);
      if (doc) {
        await tx.store.put({ ...doc, title: clean, updatedAt: Date.now() });
      }
      await tx.done;
    },

    async moveDocument(docId: string, folderId: string | null): Promise<void> {
      const db = await getDb();
      const tx = db.transaction('documents', 'readwrite');
      const doc = await tx.store.get(docId);
      if (doc) {
        await tx.store.put({ ...doc, folderId, updatedAt: Date.now() });
      }
      await tx.done;
    },

    async duplicateDocument(docId: string): Promise<StoredDocument> {
      const db = await getDb();
      const tx = db.transaction(['documents', 'blobs'], 'readwrite');
      const docStore = tx.objectStore('documents');
      const blobStore = tx.objectStore('blobs');

      const rawOrig = await docStore.get(docId);
      if (!rawOrig) throw new Error('Document not found.');
      const orig = normalizeDoc(rawOrig);

      const now = Date.now();
      const newDocId = `doc-${now}-${Math.random().toString(36).slice(2, 7)}`;
      const clonedPages: StoredPageMeta[] = [];

      for (let i = 0; i < orig.pages.length; i++) {
        const p = orig.pages[i];
        const newPageId = `page-${now}-${i}-${Math.random().toString(36).slice(2, 6)}`;
        const newSrcKey = `${newPageId}:source`;
        const newPrevKey = `${newPageId}:preview`;
        const newThumbKey = `${newPageId}:thumb`;

        for (const [oldK, newK] of [
          [p.sourceBlobKey, newSrcKey],
          [p.previewBlobKey, newPrevKey],
          [p.thumbBlobKey, newThumbKey],
        ] as const) {
          const entry = await blobStore.get(oldK);
          if (entry?.blob) {
            await blobStore.put({
              key: newK,
              blob: entry.blob.slice(0, entry.blob.size, entry.blob.type),
            });
          }
        }

        clonedPages.push({
          ...p,
          id: newPageId,
          sourceBlobKey: newSrcKey,
          previewBlobKey: newPrevKey,
          thumbBlobKey: newThumbKey,
        });
      }

      const copyDoc: StoredDocument = {
        ...orig,
        id: newDocId,
        title: `${orig.title} (copy)`,
        createdAt: now,
        updatedAt: now,
        pageCount: clonedPages.length,
        coverBlobKey: clonedPages[0]?.thumbBlobKey ?? null,
        pages: clonedPages,
      };
      await docStore.put(copyDoc);
      await tx.done;
      return copyDoc;
    },

    async deleteDocument(docId: string): Promise<void> {
      const db = await getDb();
      const tx = db.transaction(['documents', 'blobs'], 'readwrite');
      const docStore = tx.objectStore('documents');
      const blobStore = tx.objectStore('blobs');
      const doc = await docStore.get(docId);
      if (doc) {
        for (const key of collectBlobKeys(doc)) {
          await blobStore.delete(key);
        }
        await docStore.delete(docId);
      }
      await tx.done;
    },

    async listFolders(): Promise<StoredFolder[]> {
      const db = await getDb();
      const all = await db.getAll('folders');
      return all.sort((a, b) => a.name.localeCompare(b.name));
    },

    async createFolder(name: string): Promise<StoredFolder> {
      const clean = name.trim();
      if (!clean) throw new Error('Enter a folder name.');
      const db = await getDb();
      const tx = db.transaction('folders', 'readwrite');
      const existing = await tx.store.getAll();
      if (existing.some((f) => f.name.toLowerCase() === clean.toLowerCase())) {
        throw new Error('A folder with this name already exists.');
      }
      const folder: StoredFolder = {
        id: `folder-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: clean,
        createdAt: Date.now(),
      };
      await tx.store.put(folder);
      await tx.done;
      return folder;
    },

    async renameFolder(folderId: string, name: string): Promise<void> {
      const clean = name.trim();
      if (!clean) throw new Error('Enter a folder name.');
      const db = await getDb();
      const tx = db.transaction('folders', 'readwrite');
      const existing = await tx.store.getAll();
      if (existing.some((f) => f.id !== folderId && f.name.toLowerCase() === clean.toLowerCase())) {
        throw new Error('A folder with this name already exists.');
      }
      const target = existing.find((f) => f.id === folderId);
      if (target) {
        await tx.store.put({ ...target, name: clean });
      }
      await tx.done;
    },

    async deleteFolder(folderId: string): Promise<void> {
      const db = await getDb();
      const tx = db.transaction(['documents', 'folders'], 'readwrite');
      const docStore = tx.objectStore('documents');
      const allDocs = await docStore.getAll();
      for (const d of allDocs) {
        if (d.folderId === folderId) {
          await docStore.put({ ...d, folderId: null, updatedAt: Date.now() });
        }
      }
      await tx.objectStore('folders').delete(folderId);
      await tx.done;
    },

    async countBlobs(): Promise<number> {
      const db = await getDb();
      return db.count('blobs');
    },

    async close(): Promise<void> {
      if (!dbPromise) return;
      const pending = dbPromise;
      dbPromise = null;
      try {
        const db = await pending;
        db.close();
      } catch {
        // ignore failed open
      }
    },
  };
}
