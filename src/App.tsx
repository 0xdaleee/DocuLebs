import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import styles from './App.module.css';
import { CameraCapture } from './components/CameraCapture';
import { ConfirmDialog } from './components/ConfirmDialog';
import { CropStage } from './components/CropStage';
import { EmptyWorkbench } from './components/EmptyWorkbench';
import { ExportDialog, type ExportRequest } from './components/ExportDialog';
import { InputDialog } from './components/InputDialog';
import { InspectorRail } from './components/InspectorRail';
import { LibraryView } from './components/LibraryView';
import { LiveAnnouncer } from './components/LiveAnnouncer';
import { SessionFilmstrip } from './components/SessionFilmstrip';
import { TopBar } from './components/TopBar';
import { downscaleImage } from './cv/grayscale';
import {
  DEFAULT_FILTER_SETTINGS,
  FALLBACK_QUAD,
  FILTER_THUMB_EDGE,
  FULL_QUAD,
  MAX_PREVIEW_EDGE,
  MAX_SOURCE_EDGE,
  ProcessingCancelledError,
  type DocumentProcessor,
  type FilterPreset,
  type FilterSettings,
  type Quad,
  type RawImage,
} from './cv/types';
import type { ExportPageAsset } from './export/pdfExporter';
import { useInstallPrompt } from './hooks/useInstallPrompt';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import { useUnsavedGuard } from './hooks/useUnsavedGuard';
import {
  blobToRawImage,
  ingestImageFiles,
  rawImageToBlob,
  type IngestBatchResult,
} from './state/imageIngest';
import {
  SessionProvider,
  useSession,
  type PageRecord,
  type SessionState,
} from './state/sessionStore';
import {
  createLibraryRepository,
  formatDefaultDocTitle,
  type DocumentSummary,
  type LibraryRepository,
  type StoredDocument,
  type StoredFolder,
} from './storage/libraryDb';
import { getStorageUsage, type StorageUsageInfo } from './storage/storageEstimate';
import { createWorkerProcessor } from './worker/processorClient';

const MAX_LIBRARY_THUMB_EDGE = 320;
const AUTO_SAVE_DEBOUNCE_MS = 350;

type ActiveView = 'loading' | 'library' | 'workbench';

type LibraryDialogState =
  | { kind: 'rename-doc'; doc: DocumentSummary; error: string | null }
  | { kind: 'move-doc'; doc: DocumentSummary; error: string | null }
  | { kind: 'delete-doc'; doc: DocumentSummary }
  | { kind: 'create-folder'; error: string | null }
  | { kind: 'delete-folder'; folder: StoredFolder }
  | null;

function cloneQuad(quad: Quad): Quad {
  return [{ ...quad[0] }, { ...quad[1] }, { ...quad[2] }, { ...quad[3] }];
}

function createId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function triggerBrowserDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Reads Blob bytes using Blob.arrayBuffer() with a FileReader fallback for jsdom. */
async function readBlobBytes(blob: Blob): Promise<Uint8Array> {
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

function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  return (err as { name?: string }).name === 'QuotaExceededError';
}

function safeRevokeUrl(url: string): void {
  if (typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(url);
  }
}

/** Derives a <=MAX_PREVIEW_EDGE source blob when reopening large saved scans in a browser canvas environment. */
async function derivePreviewSourceBlob(
  sourceBlob: Blob,
  sourceWidth: number,
  sourceHeight: number,
): Promise<Blob> {
  if (
    Math.max(sourceWidth, sourceHeight) <= MAX_PREVIEW_EDGE ||
    typeof createImageBitmap !== 'function' ||
    typeof document === 'undefined'
  ) {
    return sourceBlob;
  }
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(sourceBlob);
    const longest = Math.max(bitmap.width, bitmap.height);
    if (longest <= MAX_PREVIEW_EDGE) return sourceBlob;
    const scale = MAX_PREVIEW_EDGE / longest;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return sourceBlob;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const encoded = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((blob) => resolve(blob), 'image/jpeg', 0.9),
    );
    return encoded ?? sourceBlob;
  } catch {
    return sourceBlob;
  } finally {
    bitmap?.close();
  }
}

export interface DocuLensAppProps {
  processor?: DocumentProcessor;
  fileIngester?: (files: File[]) => Promise<IngestBatchResult>;
  rawLoader?: (blob: Blob) => Promise<RawImage>;
  blobEncoder?: (img: RawImage, mime: 'image/jpeg' | 'image/png', quality: number) => Promise<Blob>;
  downloadBlob?: (blob: Blob, filename: string) => void;
  libraryRepo?: LibraryRepository | null;
}

function DocuLensWorkbench({
  processor: injectedProcessor,
  fileIngester = ingestImageFiles,
  rawLoader = blobToRawImage,
  blobEncoder = rawImageToBlob,
  downloadBlob = triggerBrowserDownload,
  libraryRepo,
}: DocuLensAppProps) {
  const { state, dispatch } = useSession();
  const isOnline = useOnlineStatus();
  const { canInstall, promptInstall } = useInstallPrompt();

  const ownedRepoRef = useRef<LibraryRepository | null>(null);
  if (libraryRepo === undefined && !ownedRepoRef.current) {
    ownedRepoRef.current = createLibraryRepository();
  }
  const repo = libraryRepo === undefined ? ownedRepoRef.current : libraryRepo;

  const [activeView, setActiveView] = useState<ActiveView>(() => (repo ? 'loading' : 'workbench'));
  const [storageAvailable, setStorageAvailable] = useState<boolean>(() => repo !== null);
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [folders, setFolders] = useState<StoredFolder[]>([]);
  const [coverUrls, setCoverUrls] = useState<Partial<Record<string, string>>>({});
  const [storageUsage, setStorageUsage] = useState<StorageUsageInfo | null>(null);
  const [libraryDialog, setLibraryDialog] = useState<LibraryDialogState>(null);

  const [cameraOpen, setCameraOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [isComparing, setIsComparing] = useState(false);
  const [politeMessage, setPoliteMessage] = useState('');
  const [alertMessage, setAlertMessage] = useState<string | null>(null);

  const renderCounterRef = useRef(0);
  const latestSeqByPageRef = useRef<Map<string, number>>(new Map());
  const enhanceAssetKeyRef = useRef<Map<string, string>>(new Map());
  const enhanceSeqRef = useRef<Map<string, number>>(new Map());
  const isExportingRef = useRef(false);
  const pendingPoliteRef = useRef<string | null>(null);
  const unmountedRef = useRef(false);

  // Auto-save coordination refs
  const stateRef = useRef(state);
  stateRef.current = state;
  const activeViewRef = useRef(activeView);
  activeViewRef.current = activeView;
  const activePageIdsRef = useRef<Set<string>>(new Set());
  activePageIdsRef.current = new Set(state.pages.map((p) => p.id));

  const pendingSaveKindRef = useRef<'immediate' | 'debounced' | null>(null);
  const saveDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveChainRef = useRef<Promise<void>>(Promise.resolve());
  const saveSeqRef = useRef(0);
  const openSeqRef = useRef(0);
  const sessionEpochRef = useRef(0);
  const savingDocIdsRef = useRef<Map<string, number>>(new Map());
  const docCreatedAtRef = useRef<Map<string, number>>(new Map());
  const persistedDocIdsRef = useRef<Set<string>>(new Set());
  const persistedBlobsRef = useRef<Map<string, Map<string, Blob>>>(new Map());
  const coverUrlCacheRef = useRef<Map<string, { blob: Blob; url: string }>>(new Map());

  const ownedProcessor = useMemo(
    () => injectedProcessor ?? createWorkerProcessor(),
    [injectedProcessor],
  );

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      if (saveDebounceTimerRef.current) {
        clearTimeout(saveDebounceTimerRef.current);
        saveDebounceTimerRef.current = null;
      }
      if (!injectedProcessor) ownedProcessor.dispose();
      for (const entry of coverUrlCacheRef.current.values()) {
        safeRevokeUrl(entry.url);
      }
      coverUrlCacheRef.current.clear();
      if (libraryRepo === undefined && ownedRepoRef.current) {
        void ownedRepoRef.current.close();
      }
    };
  }, [injectedProcessor, ownedProcessor, libraryRepo]);

  useUnsavedGuard(
    state.saveStatus === 'saving' ||
      ((!storageAvailable || state.saveStatus === 'error') &&
        state.pages.length > 0 &&
        state.hasUnexportedChanges),
  );

  const syncCoverUrls = useCallback((docs: DocumentSummary[]) => {
    const cache = coverUrlCacheRef.current;
    const nextIds = new Set<string>();
    const nextMap: Partial<Record<string, string>> = {};

    for (const doc of docs) {
      if (!doc.coverBlob) continue;
      nextIds.add(doc.id);
      const existing = cache.get(doc.id);
      if (existing && existing.blob === doc.coverBlob) {
        nextMap[doc.id] = existing.url;
      } else {
        if (existing) safeRevokeUrl(existing.url);
        const url = URL.createObjectURL(doc.coverBlob);
        cache.set(doc.id, { blob: doc.coverBlob, url });
        nextMap[doc.id] = url;
      }
    }

    for (const [docId, entry] of Array.from(cache.entries())) {
      if (!nextIds.has(docId)) {
        safeRevokeUrl(entry.url);
        cache.delete(docId);
      }
    }

    setCoverUrls(nextMap);
  }, []);

  const refreshLibrary = useCallback(async () => {
    if (!repo) return;
    const [docs, folderList, usage] = await Promise.all([
      repo.listDocuments(),
      repo.listFolders(),
      getStorageUsage(),
    ]);
    if (unmountedRef.current) return;
    setDocuments(docs);
    setFolders(folderList);
    setStorageUsage(usage);
    syncCoverUrls(docs);
  }, [repo, syncCoverUrls]);

  // Smart Entry boot: >= 1 saved doc -> Library; 0 docs -> Workbench; failure -> Workbench fallback
  useEffect(() => {
    if (!repo) {
      setStorageAvailable(false);
      setActiveView('workbench');
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        const [docs, folderList, usage] = await Promise.all([
          repo.listDocuments(),
          repo.listFolders(),
          getStorageUsage(),
        ]);
        if (cancelled || unmountedRef.current) return;
        setDocuments(docs);
        setFolders(folderList);
        setStorageUsage(usage);
        syncCoverUrls(docs);
        setStorageAvailable(true);
        setActiveView(docs.length > 0 ? 'library' : 'workbench');
      } catch {
        if (cancelled || unmountedRef.current) return;
        setStorageAvailable(false);
        setActiveView('workbench');
        setAlertMessage(
          'Local library storage is unavailable in this browser mode. Scans stay available until you close this tab.',
        );
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [repo, syncCoverUrls]);

  const activePage = state.pages.find((p) => p.id === state.activePageId) ?? null;
  const activePageQuadKey = activePage
    ? activePage.quad.map((pt) => `${pt.x.toFixed(4)},${pt.y.toFixed(4)}`).join(';')
    : '';
  const isActivePageError = activePage?.status === 'error';

  // Reset Compare toggle whenever active page, mode, document, or view changes (Review Focus #5)
  useEffect(() => {
    setIsComparing(false);
  }, [state.activePageId, state.mode, state.documentId, activeView]);

  const buildStoredDocumentPayload = useCallback((snapshot: SessionState) => {
    const docId = snapshot.documentId!;
    const now = Date.now();
    const createdAt = docCreatedAtRef.current.get(docId) ?? now;
    docCreatedAtRef.current.set(docId, createdAt);

    const persisted = persistedBlobsRef.current.get(docId);
    const blobsToPut = new Map<string, Blob>();
    const pagesMeta = snapshot.pages.map((p) => {
      const sourceBlobKey = `${p.id}:source`;
      const previewBlobKey = `${p.id}:preview`;
      const thumbBlobKey = `${p.id}:thumb`;

      if (p.status !== 'error') {
        if (p.sourceBlob.size > 0 && (!persisted || persisted.get(sourceBlobKey) !== p.sourceBlob)) {
          blobsToPut.set(sourceBlobKey, p.sourceBlob);
        }
        const previewToPersist = p.renderedPreviewBlob ?? p.previewSourceBlob;
        if (
          previewToPersist &&
          previewToPersist.size > 0 &&
          (!persisted || persisted.get(previewBlobKey) !== previewToPersist)
        ) {
          blobsToPut.set(previewBlobKey, previewToPersist);
        }
        const thumbToPersist = p.thumbBlob ?? p.renderedPreviewBlob ?? p.previewSourceBlob;
        if (
          thumbToPersist &&
          thumbToPersist.size > 0 &&
          (!persisted || persisted.get(thumbBlobKey) !== thumbToPersist)
        ) {
          blobsToPut.set(thumbBlobKey, thumbToPersist);
        }
      }

      return {
        id: p.id,
        sourceBlobKey,
        previewBlobKey,
        thumbBlobKey,
        sourceWidth: p.sourceWidth,
        sourceHeight: p.sourceHeight,
        quad: cloneQuad(p.quad),
        rotation: p.rotation,
        filter: { ...p.filter },
      };
    });

    const firstHealthyMeta = pagesMeta.find((_, idx) => snapshot.pages[idx].status !== 'error');
    const doc: StoredDocument = {
      id: docId,
      title: snapshot.documentTitle.trim() || formatDefaultDocTitle(new Date(createdAt)),
      folderId: snapshot.folderId,
      createdAt,
      updatedAt: now,
      pageCount: pagesMeta.length,
      coverBlobKey: firstHealthyMeta?.thumbBlobKey ?? null,
      pages: pagesMeta,
    };

    return { doc, blobsToPut };
  }, []);

  const performSave = useCallback(
    (snapshot: SessionState): Promise<void> => {
      if (!repo || !storageAvailable || !snapshot.documentId || snapshot.pages.length === 0) {
        return Promise.resolve();
      }
      const docId = snapshot.documentId;
      const saveSeq = ++saveSeqRef.current;
      savingDocIdsRef.current.set(docId, (savingDocIdsRef.current.get(docId) ?? 0) + 1);
      dispatch({ type: 'SET_SAVE_STATUS', saveStatus: 'saving' });

      const run = async () => {
        try {
          const { doc, blobsToPut } = buildStoredDocumentPayload(snapshot);
          await repo.saveDocument(doc, blobsToPut);
          persistedDocIdsRef.current.add(doc.id);

          let cached = persistedBlobsRef.current.get(doc.id);
          if (!cached) {
            cached = new Map();
            persistedBlobsRef.current.set(doc.id, cached);
          }
          const validKeys = new Set<string>();
          for (const p of doc.pages) {
            validKeys.add(p.sourceBlobKey);
            validKeys.add(p.previewBlobKey);
            validKeys.add(p.thumbBlobKey);
          }
          for (const k of Array.from(cached.keys())) {
            if (!validKeys.has(k)) cached.delete(k);
          }
          for (const [k, b] of blobsToPut) {
            cached.set(k, b);
          }

          if (unmountedRef.current) return;
          if (saveSeq === saveSeqRef.current) {
            dispatch({ type: 'SET_SAVE_STATUS', saveStatus: 'saved' });
            if (activeViewRef.current === 'library') {
              await refreshLibrary();
            } else {
              const usage = await getStorageUsage();
              if (!unmountedRef.current) {
                setStorageUsage(usage);
              }
            }
          }
        } catch (err) {
          if (unmountedRef.current) return;
          if (saveSeq === saveSeqRef.current) {
            dispatch({ type: 'SET_SAVE_STATUS', saveStatus: 'error' });
            if (isQuotaExceededError(err)) {
              setAlertMessage(
                'Device storage is full. Export this scan or delete older documents in Library to free space.',
              );
            } else {
              setAlertMessage('Could not save changes locally. Export this scan to keep a copy.');
            }
          }
        } finally {
          const remaining = (savingDocIdsRef.current.get(docId) ?? 1) - 1;
          if (remaining <= 0) {
            savingDocIdsRef.current.delete(docId);
          } else {
            savingDocIdsRef.current.set(docId, remaining);
          }
        }
      };

      const chained = saveChainRef.current.then(run, run);
      saveChainRef.current = chained;
      return chained;
    },
    [buildStoredDocumentPayload, dispatch, refreshLibrary, repo, storageAvailable],
  );

  // Auto-save effect reacting to structural (immediate) and continuous (350ms debounced) edits
  useEffect(() => {
    const kind = pendingSaveKindRef.current;
    if (!kind) return;
    pendingSaveKindRef.current = null;

    if (!repo || !storageAvailable || !state.documentId) return;

    if (saveDebounceTimerRef.current) {
      clearTimeout(saveDebounceTimerRef.current);
      saveDebounceTimerRef.current = null;
    }

    if (state.pages.length === 0) {
      const docIdToDelete = state.documentId;
      const seq = ++saveSeqRef.current;
      const hasInFlightSave = (savingDocIdsRef.current.get(docIdToDelete) ?? 0) > 0;
      if (kind === 'immediate' && (persistedDocIdsRef.current.has(docIdToDelete) || hasInFlightSave)) {
        const finalizeEmptyDelete = async () => {
          if (persistedDocIdsRef.current.has(docIdToDelete)) {
            persistedDocIdsRef.current.delete(docIdToDelete);
            persistedBlobsRef.current.delete(docIdToDelete);
            await repo.deleteDocument(docIdToDelete).catch(() => undefined);
          }
          if (!unmountedRef.current && seq === saveSeqRef.current) {
            dispatch({ type: 'SET_SAVE_STATUS', saveStatus: 'idle' });
            const usage = await getStorageUsage();
            if (!unmountedRef.current) {
              setStorageUsage(usage);
            }
          }
        };
        const chained = saveChainRef.current.then(finalizeEmptyDelete, finalizeEmptyDelete);
        saveChainRef.current = chained;
      } else {
        dispatch({ type: 'SET_SAVE_STATUS', saveStatus: 'idle' });
      }
      return;
    }

    if (kind === 'immediate') {
      void performSave(state);
    } else {
      dispatch({ type: 'SET_SAVE_STATUS', saveStatus: 'saving' });
      saveDebounceTimerRef.current = setTimeout(() => {
        saveDebounceTimerRef.current = null;
        void performSave(stateRef.current);
      }, AUTO_SAVE_DEBOUNCE_MS);
    }
  }, [
    state.pages,
    state.documentId,
    state.documentTitle,
    state.folderId,
    repo,
    storageAvailable,
    performSave,
    dispatch,
    state,
  ]);

  const scheduleSave = useCallback(
    (kind: 'immediate' | 'debounced') => {
      if (!repo || !storageAvailable) return;
      if (kind === 'immediate' || pendingSaveKindRef.current !== 'immediate') {
        pendingSaveKindRef.current = kind;
      }
    },
    [repo, storageAvailable],
  );

  const flushPendingSave = useCallback(async () => {
    if (saveDebounceTimerRef.current) {
      clearTimeout(saveDebounceTimerRef.current);
      saveDebounceTimerRef.current = null;
      pendingSaveKindRef.current = null;
      await performSave(stateRef.current);
    } else if (pendingSaveKindRef.current !== null) {
      pendingSaveKindRef.current = null;
      await performSave(stateRef.current);
    } else {
      await saveChainRef.current;
    }
  }, [performSave]);

  const encodeThumbnail = useCallback(
    async (processed: RawImage, previewBlob: Blob): Promise<Blob> => {
      if (Math.max(processed.width, processed.height) <= MAX_LIBRARY_THUMB_EDGE) {
        return previewBlob;
      }
      try {
        const thumbRaw = downscaleImage(processed, MAX_LIBRARY_THUMB_EDGE);
        return await blobEncoder(thumbRaw, 'image/jpeg', 0.8);
      } catch {
        return previewBlob;
      }
    },
    [blobEncoder],
  );

  const renderPagePreview = useCallback(
    async (page: Pick<PageRecord, 'id' | 'previewSourceBlob' | 'quad' | 'rotation' | 'filter'>) => {
      const seq = ++renderCounterRef.current;
      latestSeqByPageRef.current.set(page.id, seq);
      dispatch({ type: 'SET_PAGE_STATUS', pageId: page.id, status: 'processing' });
      try {
        const raw = await rawLoader(page.previewSourceBlob);
        if (latestSeqByPageRef.current.get(page.id) !== seq || unmountedRef.current) return;
        const processed = await ownedProcessor.processPage(
          {
            image: raw,
            quad: page.quad,
            rotation: page.rotation,
            filter: page.filter,
            maxOutputEdge: MAX_PREVIEW_EDGE,
          },
          { cancelKey: page.id },
        );
        if (latestSeqByPageRef.current.get(page.id) !== seq || unmountedRef.current) return;
        const previewBlob = await blobEncoder(processed, 'image/jpeg', 0.86);
        if (latestSeqByPageRef.current.get(page.id) !== seq || unmountedRef.current) return;
        const thumbBlob = await encodeThumbnail(processed, previewBlob);
        if (latestSeqByPageRef.current.get(page.id) !== seq || unmountedRef.current) return;
        const previewUrl = URL.createObjectURL(previewBlob);
        const thumbUrl = URL.createObjectURL(thumbBlob);
        scheduleSave('immediate');
        dispatch({
          type: 'SET_RENDERED_PREVIEW',
          pageId: page.id,
          previewUrl,
          thumbnailUrl: thumbUrl,
          renderedPreviewBlob: previewBlob,
          thumbBlob,
          renderSeq: seq,
        });
      } catch (err) {
        if (err instanceof ProcessingCancelledError) return;
        if (latestSeqByPageRef.current.get(page.id) !== seq || unmountedRef.current) return;
        dispatch({
          type: 'SET_PAGE_STATUS',
          pageId: page.id,
          status: 'error',
          errorMessage: 'Page processing failed. Retry or adjust crop.',
        });
        setAlertMessage('Page processing failed. Try applying the crop again.');
      }
    },
    [blobEncoder, dispatch, encodeThumbnail, ownedProcessor, rawLoader, scheduleSave],
  );

  // Generate 144px filter thumbnails and warped original baseline whenever entering/updating enhance mode
  useEffect(() => {
    if (
      activeView !== 'workbench' ||
      state.mode !== 'enhance' ||
      !activePage ||
      isActivePageError
    ) {
      return;
    }

    const pageId = activePage.id;
    const assetKey = `${activePage.rotation}|${activePageQuadKey}`;
    const hasThumbs =
      activePage.filterThumbUrls && Object.keys(activePage.filterThumbUrls).length === 5;
    const hasOrig = Boolean(activePage.renderedOriginalUrl);
    if (enhanceAssetKeyRef.current.get(pageId) === assetKey && hasThumbs && hasOrig) {
      return;
    }

    enhanceAssetKeyRef.current.set(pageId, assetKey);
    const seq = (enhanceSeqRef.current.get(pageId) ?? 0) + 1;
    enhanceSeqRef.current.set(pageId, seq);

    const pageSnapshot = activePage;
    let effectCancelled = false;
    let completed = false;

    (async () => {
      try {
        const raw = await rawLoader(pageSnapshot.previewSourceBlob);
        if (
          effectCancelled ||
          unmountedRef.current ||
          enhanceSeqRef.current.get(pageId) !== seq ||
          !activePageIdsRef.current.has(pageId)
        ) {
          return;
        }

        const origPromise = ownedProcessor
          .processPage(
            {
              image: raw,
              quad: pageSnapshot.quad,
              rotation: pageSnapshot.rotation,
              filter: { preset: 'original', brightness: 0, contrast: 0 },
              maxOutputEdge: MAX_PREVIEW_EDGE,
            },
            { cancelKey: `orig:${pageId}` },
          )
          .then(async (origRaw) => {
            const origBlob = await blobEncoder(origRaw, 'image/jpeg', 0.86);
            if (
              effectCancelled ||
              unmountedRef.current ||
              enhanceSeqRef.current.get(pageId) !== seq ||
              !activePageIdsRef.current.has(pageId)
            ) {
              return;
            }
            const originalUrl = URL.createObjectURL(origBlob);
            dispatch({ type: 'SET_ORIGINAL_PREVIEW', pageId, originalUrl });
          })
          .catch(() => undefined);

        const thumbsPromise = ownedProcessor
          .generateFilterThumbnails(
            {
              image: raw,
              quad: pageSnapshot.quad,
              rotation: pageSnapshot.rotation,
              thumbEdge: FILTER_THUMB_EDGE,
            },
            { cancelKey: `fthumb:${pageId}` },
          )
          .then(async (thumbSet) => {
            const presets = ['enhance', 'lighten', 'bw', 'grayscale', 'original'] as const;
            const encoded = await Promise.all(
              presets.map(async (preset) => ({
                preset,
                blob: await blobEncoder(thumbSet[preset], 'image/jpeg', 0.8),
              })),
            );
            if (
              effectCancelled ||
              unmountedRef.current ||
              enhanceSeqRef.current.get(pageId) !== seq ||
              !activePageIdsRef.current.has(pageId)
            ) {
              return;
            }
            const filterThumbUrls: Partial<Record<FilterPreset, string>> = {};
            for (const entry of encoded) {
              filterThumbUrls[entry.preset] = URL.createObjectURL(entry.blob);
            }
            dispatch({ type: 'SET_FILTER_THUMBS', pageId, filterThumbUrls });
          })
          .catch(() => undefined);

        await Promise.all([origPromise, thumbsPromise]);
        if (!effectCancelled && !unmountedRef.current) {
          completed = true;
        }
      } catch {
        // Primary preview pipeline handles error notifications
      }
    })();

    return () => {
      effectCancelled = true;
      if (!completed && enhanceAssetKeyRef.current.get(pageId) === assetKey) {
        enhanceAssetKeyRef.current.delete(pageId);
      }
    };
  }, [
    activeView,
    state.mode,
    activePage?.id,
    activePage?.rotation,
    activePageQuadKey,
    isActivePageError,
    rawLoader,
    ownedProcessor,
    blobEncoder,
    dispatch,
  ]);

  const handleFilesSelected = useCallback(
    async (files: File[]) => {
      const epoch = sessionEpochRef.current;
      setCameraOpen(false);
      setIsComparing(false);
      const { imported, errors } = await fileIngester(files);
      if (epoch !== sessionEpochRef.current || unmountedRef.current) return;
      if (errors.length > 0) {
        setAlertMessage(errors.join(' '));
      }

      let batchDocId: string | null = null;
      let batchDocTitle = '';

      for (const item of imported) {
        if (epoch !== sessionEpochRef.current || unmountedRef.current) break;
        const id = createId('page');
        let quad = cloneQuad(FALLBACK_QUAD);
        let usedFallback = true;
        try {
          const detection = await ownedProcessor.detectCorners(item.previewRaw);
          if (epoch !== sessionEpochRef.current || unmountedRef.current) break;
          quad = detection.quad;
          usedFallback = detection.usedFallback;
        } catch {
          if (epoch !== sessionEpochRef.current || unmountedRef.current) break;
          setAlertMessage('Auto-detect failed on one page. Adjust corners manually.');
        }

        const activeDocId: string =
          stateRef.current.documentId ?? batchDocId ?? createId('doc');
        const activeDocTitle: string =
          stateRef.current.documentTitle || batchDocTitle || formatDefaultDocTitle();
        batchDocId = activeDocId;
        batchDocTitle = activeDocTitle;
        const newPage: PageRecord = {
          id,
          sourceBlob: item.sourceBlob,
          sourceWidth: item.sourceWidth,
          sourceHeight: item.sourceHeight,
          previewSourceBlob: item.previewSourceBlob,
          quad,
          rotation: 0,
          filter: { ...DEFAULT_FILTER_SETTINGS },
          renderedPreviewUrl: null,
          thumbnailUrl: null,
          renderedOriginalUrl: null,
          filterThumbUrls: {},
          thumbBlob: null,
          renderedPreviewBlob: null,
          renderSeq: 0,
          status: 'ready',
        };
        scheduleSave('immediate');
        dispatch({
          type: 'ADD_PAGE',
          page: newPage,
          switchToMode: 'crop',
          documentId: activeDocId,
          documentTitle: activeDocTitle,
        });
        if (usedFallback) {
          setPoliteMessage('Page added. Adjust corners if edges look off.');
        } else {
          setPoliteMessage('Page added.');
        }
        void renderPagePreview(newPage);
      }
    },
    [dispatch, fileIngester, ownedProcessor, renderPagePreview, scheduleSave],
  );

  const handleAutoDetect = async () => {
    const targetPage = stateRef.current.pages.find((p) => p.id === stateRef.current.activePageId);
    if (!targetPage) return;
    const epoch = sessionEpochRef.current;
    const pageId = targetPage.id;
    try {
      const raw = await rawLoader(targetPage.previewSourceBlob);
      if (
        epoch !== sessionEpochRef.current ||
        unmountedRef.current ||
        !activePageIdsRef.current.has(pageId)
      ) {
        return;
      }
      const detection = await ownedProcessor.detectCorners(raw);
      if (
        epoch !== sessionEpochRef.current ||
        unmountedRef.current ||
        !activePageIdsRef.current.has(pageId)
      ) {
        return;
      }
      scheduleSave('debounced');
      dispatch({ type: 'UPDATE_QUAD', pageId, quad: detection.quad });
      setPoliteMessage(
        detection.usedFallback ? 'Reset corners to default margin.' : 'Document corners updated.',
      );
    } catch {
      if (
        epoch !== sessionEpochRef.current ||
        unmountedRef.current ||
        !activePageIdsRef.current.has(pageId)
      ) {
        return;
      }
      setAlertMessage('Auto-detect failed. Adjust corners manually.');
    }
  };

  const handleQuadChange = (quad: Quad) => {
    if (!activePage) return;
    scheduleSave('debounced');
    dispatch({ type: 'UPDATE_QUAD', pageId: activePage.id, quad });
  };

  const handleFilterChange = (filter: FilterSettings) => {
    if (!activePage) return;
    scheduleSave('debounced');
    dispatch({ type: 'UPDATE_FILTER', pageId: activePage.id, filter });
    void renderPagePreview({ ...activePage, filter });
  };

  const handleRotatePage = (pageId: string) => {
    const target = stateRef.current.pages.find((p) => p.id === pageId);
    if (!target) return;
    const nextRot = ((target.rotation + 90) % 360) as PageRecord['rotation'];
    enhanceAssetKeyRef.current.delete(pageId);
    setIsComparing(false);
    scheduleSave('immediate');
    dispatch({ type: 'SET_ORIGINAL_PREVIEW', pageId, originalUrl: null });
    dispatch({ type: 'ROTATE_PAGE', pageId, delta: 90 });
    void renderPagePreview({ ...target, rotation: nextRot });
  };

  const handleApplyCrop = () => {
    if (!activePage) return;
    setIsComparing(false);
    dispatch({ type: 'SET_MODE', mode: 'enhance' });
    void renderPagePreview(activePage);
  };

  const handleRenameTitle = (title: string) => {
    scheduleSave('debounced');
    dispatch({ type: 'SET_DOCUMENT_META', documentTitle: title });
  };

  const handleBackToLibrary = async () => {
    openSeqRef.current += 1;
    sessionEpochRef.current += 1;
    setCameraOpen(false);
    setExportOpen(false);
    setExportError(null);
    setIsComparing(false);
    await flushPendingSave();
    try {
      await refreshLibrary();
    } catch {
      if (!unmountedRef.current) {
        setAlertMessage('Could not refresh saved documents.');
      }
    }
    if (!unmountedRef.current) {
      setActiveView('library');
    }
  };

  const resetWorkbenchSession = useCallback(() => {
    if (saveDebounceTimerRef.current) {
      clearTimeout(saveDebounceTimerRef.current);
      saveDebounceTimerRef.current = null;
    }
    pendingSaveKindRef.current = null;
    saveSeqRef.current += 1;
    openSeqRef.current += 1;
    sessionEpochRef.current += 1;
    latestSeqByPageRef.current.clear();
    enhanceAssetKeyRef.current.clear();
    enhanceSeqRef.current.clear();
    setCameraOpen(false);
    setExportOpen(false);
    setExportError(null);
    setIsComparing(false);
    dispatch({ type: 'RESET_SESSION' });
  }, [dispatch]);

  const handleNewScan = () => {
    resetWorkbenchSession();
    setActiveView('workbench');
  };

  const handleOpenDocument = async (docId: string) => {
    if (!repo) return;
    const openSeq = ++openSeqRef.current;
    sessionEpochRef.current += 1;
    try {
      const loaded = await repo.getDocumentWithBlobs(docId);
      if (openSeq !== openSeqRef.current || unmountedRef.current) return;
      if (!loaded) {
        setAlertMessage('Could not open document. It may have been removed.');
        await refreshLibrary();
        return;
      }

      const preparedPages: Array<{
        meta: StoredDocument['pages'][number];
        sourceBlob: Blob | null;
        previewSourceBlob: Blob | null;
        renderedPreviewBlob: Blob | null;
        thumbBlob: Blob | null;
      }> = [];

      for (const meta of loaded.doc.pages) {
        const sourceBlob = loaded.blobs.get(meta.sourceBlobKey);
        if (!sourceBlob || sourceBlob.size === 0) {
          preparedPages.push({
            meta,
            sourceBlob: null,
            previewSourceBlob: null,
            renderedPreviewBlob: null,
            thumbBlob: null,
          });
          continue;
        }

        const rawPreview = loaded.blobs.get(meta.previewBlobKey) ?? null;
        const renderedPreviewBlob = rawPreview && rawPreview.size > 0 ? rawPreview : null;
        const rawThumb = loaded.blobs.get(meta.thumbBlobKey) ?? renderedPreviewBlob;
        const thumbBlob = rawThumb && rawThumb.size > 0 ? rawThumb : null;
        const previewSourceBlob = await derivePreviewSourceBlob(
          sourceBlob,
          meta.sourceWidth,
          meta.sourceHeight,
        );
        if (openSeq !== openSeqRef.current || unmountedRef.current) return;
        preparedPages.push({
          meta,
          sourceBlob,
          previewSourceBlob,
          renderedPreviewBlob,
          thumbBlob,
        });
      }

      if (openSeq !== openSeqRef.current || unmountedRef.current) return;

      const cachedBlobs = new Map<string, Blob>();
      const pages: PageRecord[] = [];
      const createdUrls: string[] = [];

      try {
        for (const item of preparedPages) {
          const { meta, sourceBlob, previewSourceBlob, renderedPreviewBlob, thumbBlob } = item;
          if (!sourceBlob || sourceBlob.size === 0 || !previewSourceBlob || previewSourceBlob.size === 0) {
            pages.push({
              id: meta.id,
              sourceBlob: new Blob([], { type: 'image/jpeg' }),
              sourceWidth: meta.sourceWidth,
              sourceHeight: meta.sourceHeight,
              previewSourceBlob: new Blob([], { type: 'image/jpeg' }),
              quad: cloneQuad(meta.quad),
              rotation: meta.rotation,
              filter: { ...meta.filter },
              renderedPreviewUrl: null,
              thumbnailUrl: null,
              renderedOriginalUrl: null,
              filterThumbUrls: {},
              thumbBlob: null,
              renderedPreviewBlob: null,
              renderSeq: 0,
              status: 'error',
              errorMessage: 'Saved image data is missing for this page. Delete or re-scan it.',
            });
            continue;
          }

          const previewUrl = renderedPreviewBlob ? URL.createObjectURL(renderedPreviewBlob) : null;
          if (previewUrl) createdUrls.push(previewUrl);
          const thumbnailUrl = thumbBlob ? URL.createObjectURL(thumbBlob) : null;
          if (thumbnailUrl) createdUrls.push(thumbnailUrl);

          cachedBlobs.set(meta.sourceBlobKey, sourceBlob);
          if (renderedPreviewBlob) cachedBlobs.set(meta.previewBlobKey, renderedPreviewBlob);
          if (thumbBlob) cachedBlobs.set(meta.thumbBlobKey, thumbBlob);

          pages.push({
            id: meta.id,
            sourceBlob,
            sourceWidth: meta.sourceWidth,
            sourceHeight: meta.sourceHeight,
            previewSourceBlob,
            quad: cloneQuad(meta.quad),
            rotation: meta.rotation,
            filter: { ...meta.filter },
            renderedPreviewUrl: previewUrl,
            thumbnailUrl,
            renderedOriginalUrl: null,
            filterThumbUrls: {},
            thumbBlob,
            renderedPreviewBlob,
            renderSeq: previewUrl ? 1 : 0,
            status: 'ready',
          });
        }
      } catch (err) {
        for (const url of createdUrls) {
          safeRevokeUrl(url);
        }
        throw err;
      }

      persistedDocIdsRef.current.add(loaded.doc.id);
      persistedBlobsRef.current.set(loaded.doc.id, cachedBlobs);
      docCreatedAtRef.current.set(loaded.doc.id, loaded.doc.createdAt);
      pendingSaveKindRef.current = null;
      saveSeqRef.current += 1;
      latestSeqByPageRef.current.clear();
      enhanceAssetKeyRef.current.clear();
      enhanceSeqRef.current.clear();
      setIsComparing(false);
      setCameraOpen(false);

      dispatch({
        type: 'LOAD_DOCUMENT',
        documentId: loaded.doc.id,
        documentTitle: loaded.doc.title,
        folderId: loaded.doc.folderId,
        pages,
        mode: pages.length > 0 ? 'enhance' : 'crop',
      });
      setActiveView('workbench');

      for (const page of pages) {
        if (page.status === 'ready' && !page.renderedPreviewUrl) {
          void renderPagePreview(page);
        }
      }
    } catch {
      if (openSeq === openSeqRef.current && !unmountedRef.current) {
        setAlertMessage('Could not load this document from local storage.');
      }
    }
  };

  const handleDuplicateDocument = async (doc: DocumentSummary) => {
    if (!repo) return;
    try {
      await repo.duplicateDocument(doc.id);
      await refreshLibrary();
      setPoliteMessage('Document duplicated');
    } catch (err) {
      if (isQuotaExceededError(err)) {
        setAlertMessage(
          'Device storage is full. Export this scan or delete older documents in Library to free space.',
        );
      } else {
        setAlertMessage('Could not duplicate document.');
      }
    }
  };

  const handleLibraryDialogSubmit = async (value: string) => {
    if (!repo || !libraryDialog) return;
    try {
      if (libraryDialog.kind === 'create-folder') {
        await repo.createFolder(value);
        setLibraryDialog(null);
        await refreshLibrary();
        setPoliteMessage('Folder created');
      } else if (libraryDialog.kind === 'rename-doc') {
        await repo.renameDocument(libraryDialog.doc.id, value);
        if (stateRef.current.documentId === libraryDialog.doc.id) {
          dispatch({ type: 'SET_DOCUMENT_META', documentTitle: value.trim() });
        }
        setLibraryDialog(null);
        await refreshLibrary();
        setPoliteMessage('Document renamed');
      } else if (libraryDialog.kind === 'move-doc') {
        const nextFolderId = value === '' ? null : value;
        await repo.moveDocument(libraryDialog.doc.id, nextFolderId);
        if (stateRef.current.documentId === libraryDialog.doc.id) {
          dispatch({ type: 'SET_DOCUMENT_META', folderId: nextFolderId });
        }
        setLibraryDialog(null);
        await refreshLibrary();
        setPoliteMessage('Document moved');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Action failed.';
      if (
        libraryDialog.kind === 'create-folder' ||
        libraryDialog.kind === 'rename-doc' ||
        libraryDialog.kind === 'move-doc'
      ) {
        setLibraryDialog({ ...libraryDialog, error: msg });
      }
    }
  };

  const handleConfirmDialog = async () => {
    if (!repo || !libraryDialog) return;
    try {
      if (libraryDialog.kind === 'delete-doc') {
        const deletedId = libraryDialog.doc.id;
        await repo.deleteDocument(deletedId);
        persistedDocIdsRef.current.delete(deletedId);
        persistedBlobsRef.current.delete(deletedId);
        if (stateRef.current.documentId === deletedId) {
          resetWorkbenchSession();
        }
        setLibraryDialog(null);
        await refreshLibrary();
        setPoliteMessage('Document deleted');
      } else if (libraryDialog.kind === 'delete-folder') {
        const deletedFolderId = libraryDialog.folder.id;
        await repo.deleteFolder(deletedFolderId);
        if (stateRef.current.folderId === deletedFolderId) {
          dispatch({ type: 'SET_DOCUMENT_META', folderId: null });
        }
        setLibraryDialog(null);
        await refreshLibrary();
        setPoliteMessage('Folder deleted');
      }
    } catch {
      setLibraryDialog(null);
      setAlertMessage('Could not complete deletion.');
    }
  };

  const flushPendingPolite = useCallback(() => {
    const pending = pendingPoliteRef.current;
    if (pending) {
      pendingPoliteRef.current = null;
      setPoliteMessage(pending);
    }
  }, []);

  useEffect(() => {
    if (!exportOpen) {
      flushPendingPolite();
    }
  }, [exportOpen, flushPendingPolite]);

  const handleExportClose = useCallback(() => {
    setExportOpen(false);
    setExportError(null);
    flushPendingPolite();
  }, [flushPendingPolite]);

  const handleExport = async (req: ExportRequest) => {
    const pages = stateRef.current.pages;
    if (pages.length === 0 || isExportingRef.current) return;
    if (pages.some((p) => p.status === 'error' || p.sourceBlob.size === 0)) {
      setExportError('Remove or re-scan damaged pages before exporting.');
      return;
    }
    const epoch = sessionEpochRef.current;
    isExportingRef.current = true;
    setIsExporting(true);
    setExportError(null);
    setPoliteMessage('');
    pendingPoliteRef.current = null;
    try {
      const targetMime: 'image/jpeg' | 'image/png' =
        req.format === 'png' ? 'image/png' : 'image/jpeg';
      const assets: ExportPageAsset[] = [];

      for (const page of pages) {
        const fullRaw = await rawLoader(page.sourceBlob);
        if (epoch !== sessionEpochRef.current || unmountedRef.current) return;
        const processed = await ownedProcessor.processPage({
          image: fullRaw,
          quad: page.quad,
          rotation: page.rotation,
          filter: page.filter,
          maxOutputEdge: MAX_SOURCE_EDGE,
        });
        if (epoch !== sessionEpochRef.current || unmountedRef.current) return;
        const blob = await blobEncoder(processed, targetMime, req.quality / 100);
        if (epoch !== sessionEpochRef.current || unmountedRef.current) return;
        const bytes = await readBlobBytes(blob);
        if (epoch !== sessionEpochRef.current || unmountedRef.current) return;
        assets.push({
          width: processed.width,
          height: processed.height,
          bytes,
          mime: blob.type === 'image/png' ? 'image/png' : 'image/jpeg',
        });
      }

      if (req.format === 'pdf') {
        const { exportPdf, sanitizeFilename } = await import('./export/pdfExporter');
        if (epoch !== sessionEpochRef.current || unmountedRef.current) return;
        const pdfBlob = await exportPdf(assets, { pageSize: req.pageSize });
        if (epoch !== sessionEpochRef.current || unmountedRef.current) return;
        downloadBlob(pdfBlob, `${sanitizeFilename(req.filename)}.pdf`);
        pendingPoliteRef.current = 'PDF saved';
      } else {
        const { exportImages } = await import('./export/imageExporter');
        if (epoch !== sessionEpochRef.current || unmountedRef.current) return;
        const imgResult = await exportImages(assets, {
          format: req.format,
          baseName: req.filename,
        });
        if (epoch !== sessionEpochRef.current || unmountedRef.current) return;
        downloadBlob(imgResult.blob, imgResult.filename);
        pendingPoliteRef.current = req.format === 'png' ? 'PNG saved' : 'JPEG saved';
      }

      if (epoch !== sessionEpochRef.current || unmountedRef.current) return;
      dispatch({ type: 'MARK_EXPORTED' });
      setExportOpen(false);
    } catch {
      if (epoch !== sessionEpochRef.current || unmountedRef.current) return;
      pendingPoliteRef.current = null;
      setExportError('Export failed. Try lowering quality or exporting fewer pages.');
    } finally {
      isExportingRef.current = false;
      if (!unmountedRef.current) {
        setIsExporting(false);
      }
    }
  };

  const isAnyProcessing = state.pages.some((p) => p.status === 'processing') || isExporting;
  const topBarView = activeView === 'library' ? 'library' : 'workbench';

  return (
    <div className={styles.app}>
      <TopBar
        view={topBarView}
        pageCount={state.pages.length}
        isProcessing={isAnyProcessing}
        exportDisabled={isAnyProcessing}
        isOffline={!isOnline}
        canInstall={canInstall}
        onInstall={() => void promptInstall()}
        onNewScan={handleNewScan}
        showLibraryBack={storageAvailable && activeView === 'workbench'}
        onBackToLibrary={() => void handleBackToLibrary()}
        documentTitle={state.documentTitle}
        onRenameTitle={handleRenameTitle}
        saveStatus={storageAvailable ? state.saveStatus : 'idle'}
        onOpenExport={() => {
          setExportError(null);
          setExportOpen(true);
        }}
        onResetSession={() => {
          resetWorkbenchSession();
          setPoliteMessage('Session cleared');
        }}
      />
      <LiveAnnouncer
        politeMessage={politeMessage}
        alertMessage={alertMessage}
        onDismissAlert={() => setAlertMessage(null)}
      />

      <main className={styles.workbench}>
        {activeView === 'loading' ? (
          <p className={styles.loadingState}>Loading library...</p>
        ) : activeView === 'library' ? (
          <LibraryView
            documents={documents}
            folders={folders}
            coverUrls={coverUrls}
            storageUsage={storageUsage}
            onNewScan={handleNewScan}
            onOpenDocument={(docId) => void handleOpenDocument(docId)}
            onRenameDocument={(doc) => setLibraryDialog({ kind: 'rename-doc', doc, error: null })}
            onMoveDocument={(doc) => setLibraryDialog({ kind: 'move-doc', doc, error: null })}
            onDuplicateDocument={(doc) => void handleDuplicateDocument(doc)}
            onDeleteDocument={(doc) => setLibraryDialog({ kind: 'delete-doc', doc })}
            onCreateFolder={() => setLibraryDialog({ kind: 'create-folder', error: null })}
            onDeleteFolder={(folder) => setLibraryDialog({ kind: 'delete-folder', folder })}
          />
        ) : (
          <>
            {cameraOpen ? (
              <CameraCapture
                onCaptureFile={(file) => void handleFilesSelected([file])}
                onFallbackFiles={(files) => void handleFilesSelected(files)}
                onClose={() => setCameraOpen(false)}
              />
            ) : !activePage ? (
              <EmptyWorkbench
                onOpenCamera={() => setCameraOpen(true)}
                onFilesSelected={(files) => void handleFilesSelected(files)}
              />
            ) : (
              <div className={styles.body}>
                <CropStage
                  sourceBlob={activePage.sourceBlob}
                  quad={activePage.quad}
                  rotation={activePage.rotation}
                  mode={state.mode}
                  previewUrl={activePage.renderedPreviewUrl}
                  originalPreviewUrl={activePage.renderedOriginalUrl}
                  isComparing={isComparing}
                  status={activePage.status}
                  errorMessage={activePage.errorMessage}
                  onQuadChange={handleQuadChange}
                  onRetryProcessing={() => void renderPagePreview(activePage)}
                />
                <InspectorRail
                  mode={state.mode}
                  filter={activePage.filter}
                  filterThumbs={activePage.filterThumbUrls}
                  isComparing={isComparing}
                  onToggleCompare={() => setIsComparing((prev) => !prev)}
                  onFilterChange={handleFilterChange}
                  onEditCrop={() => {
                    setIsComparing(false);
                    dispatch({ type: 'SET_MODE', mode: 'crop' });
                  }}
                  onApplyCrop={handleApplyCrop}
                  onRotate={() => handleRotatePage(activePage.id)}
                  onAutoDetect={() => void handleAutoDetect()}
                  onFullFrame={() => {
                    scheduleSave('debounced');
                    dispatch({
                      type: 'UPDATE_QUAD',
                      pageId: activePage.id,
                      quad: cloneQuad(FULL_QUAD),
                    });
                  }}
                />
              </div>
            )}

            {!cameraOpen ? (
              <SessionFilmstrip
                pages={state.pages}
                activePageId={state.activePageId}
                onSelectPage={(pageId) => {
                  setIsComparing(false);
                  dispatch({ type: 'SELECT_PAGE', pageId });
                }}
                onMovePage={(fromIndex, toIndex) => {
                  scheduleSave('immediate');
                  dispatch({ type: 'REORDER_PAGE', fromIndex, toIndex });
                }}
                onRotatePage={handleRotatePage}
                onDeletePage={(pageId) => {
                  latestSeqByPageRef.current.delete(pageId);
                  enhanceAssetKeyRef.current.delete(pageId);
                  enhanceSeqRef.current.delete(pageId);
                  scheduleSave('immediate');
                  dispatch({ type: 'REMOVE_PAGE', pageId });
                }}
                onAddPhotos={(files) => void handleFilesSelected(files)}
                onOpenCamera={() => setCameraOpen(true)}
              />
            ) : null}
          </>
        )}
      </main>

      <ExportDialog
        open={exportOpen}
        pageCount={state.pages.length}
        isExporting={isExporting}
        errorMessage={exportError}
        onClose={handleExportClose}
        onExport={(req) => void handleExport(req)}
      />

      <ConfirmDialog
        open={libraryDialog?.kind === 'delete-doc' || libraryDialog?.kind === 'delete-folder'}
        title={
          libraryDialog?.kind === 'delete-doc'
            ? `Delete ${libraryDialog.doc.title}?`
            : libraryDialog?.kind === 'delete-folder'
              ? `Delete folder ${libraryDialog.folder.name}?`
              : ''
        }
        message={
          libraryDialog?.kind === 'delete-doc'
            ? `This permanently deletes ${
                libraryDialog.doc.pageCount === 1
                  ? '1 page'
                  : `${libraryDialog.doc.pageCount} pages`
              } from this device.`
            : 'Documents inside this folder will be moved to Unfiled.'
        }
        confirmLabel="Delete"
        destructive={true}
        onCancel={() => setLibraryDialog(null)}
        onConfirm={() => void handleConfirmDialog()}
      />

      <InputDialog
        open={
          libraryDialog?.kind === 'create-folder' ||
          libraryDialog?.kind === 'rename-doc' ||
          libraryDialog?.kind === 'move-doc'
        }
        mode={libraryDialog?.kind === 'move-doc' ? 'folder-select' : 'text'}
        title={
          libraryDialog?.kind === 'create-folder'
            ? 'New folder'
            : libraryDialog?.kind === 'rename-doc'
              ? 'Rename document'
              : libraryDialog?.kind === 'move-doc'
                ? 'Move document'
                : ''
        }
        label={
          libraryDialog?.kind === 'create-folder'
            ? 'Folder name'
            : libraryDialog?.kind === 'rename-doc'
              ? 'Document title'
              : 'Folder'
        }
        initialValue={
          libraryDialog?.kind === 'rename-doc' ? libraryDialog.doc.title : ''
        }
        initialFolderId={
          libraryDialog?.kind === 'move-doc' ? libraryDialog.doc.folderId : null
        }
        folders={folders}
        submitLabel={
          libraryDialog?.kind === 'create-folder'
            ? 'Create folder'
            : libraryDialog?.kind === 'rename-doc'
              ? 'Save'
              : 'Move'
        }
        errorMessage={
          libraryDialog &&
          (libraryDialog.kind === 'create-folder' ||
            libraryDialog.kind === 'rename-doc' ||
            libraryDialog.kind === 'move-doc')
            ? libraryDialog.error
            : null
        }
        onClose={() => setLibraryDialog(null)}
        onSubmit={(value) => void handleLibraryDialogSubmit(value)}
      />
    </div>
  );
}

/** Injectable DocuLens application root wrapped in SessionProvider. */
export function DocuLensApp(props: DocuLensAppProps) {
  return (
    <SessionProvider>
      <DocuLensWorkbench {...props} />
    </SessionProvider>
  );
}

export default DocuLensApp;
