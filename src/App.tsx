import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import styles from './App.module.css';
import { CameraCapture } from './components/CameraCapture';
import { CropStage } from './components/CropStage';
import { EmptyWorkbench } from './components/EmptyWorkbench';
import { ExportDialog, type ExportRequest } from './components/ExportDialog';
import { InspectorRail } from './components/InspectorRail';
import { LiveAnnouncer } from './components/LiveAnnouncer';
import { SessionFilmstrip } from './components/SessionFilmstrip';
import { TopBar } from './components/TopBar';
import {
  DEFAULT_FILTER_SETTINGS,
  FALLBACK_QUAD,
  FULL_QUAD,
  MAX_PREVIEW_EDGE,
  MAX_SOURCE_EDGE,
  ProcessingCancelledError,
  type DocumentProcessor,
  type FilterSettings,
  type Quad,
  type RawImage,
} from './cv/types';
import type { ExportPageAsset } from './export/pdfExporter';
import { useUnsavedGuard } from './hooks/useUnsavedGuard';
import {
  blobToRawImage,
  ingestImageFiles,
  rawImageToBlob,
  type IngestBatchResult,
} from './state/imageIngest';
import { SessionProvider, useSession, type PageRecord } from './state/sessionStore';
import { createWorkerProcessor } from './worker/processorClient';

function cloneQuad(quad: Quad): Quad {
  return [{ ...quad[0] }, { ...quad[1] }, { ...quad[2] }, { ...quad[3] }];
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

export interface DocuLensAppProps {
  processor?: DocumentProcessor;
  fileIngester?: (files: File[]) => Promise<IngestBatchResult>;
  rawLoader?: (blob: Blob) => Promise<RawImage>;
  blobEncoder?: (img: RawImage, mime: 'image/jpeg' | 'image/png', quality: number) => Promise<Blob>;
  downloadBlob?: (blob: Blob, filename: string) => void;
}

function DocuLensWorkbench({
  processor: injectedProcessor,
  fileIngester = ingestImageFiles,
  rawLoader = blobToRawImage,
  blobEncoder = rawImageToBlob,
  downloadBlob = triggerBrowserDownload,
}: DocuLensAppProps) {
  const { state, dispatch } = useSession();
  const [cameraOpen, setCameraOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [politeMessage, setPoliteMessage] = useState('');
  const [alertMessage, setAlertMessage] = useState<string | null>(null);
  const renderCounterRef = useRef(0);
  const latestSeqByPageRef = useRef<Map<string, number>>(new Map());
  const isExportingRef = useRef(false);
  const pendingPoliteRef = useRef<string | null>(null);
  const announceRafRef = useRef<number | null>(null);

  const ownedProcessor = useMemo(
    () => injectedProcessor ?? createWorkerProcessor(),
    [injectedProcessor],
  );

  useEffect(() => {
    return () => {
      if (announceRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(announceRafRef.current);
      }
      if (!injectedProcessor) ownedProcessor.dispose();
    };
  }, [injectedProcessor, ownedProcessor]);

  useUnsavedGuard(state.pages.length > 0 && state.hasUnexportedChanges);

  const activePage = state.pages.find((p) => p.id === state.activePageId) ?? null;

  const renderPagePreview = useCallback(
    async (page: Pick<PageRecord, 'id' | 'previewSourceBlob' | 'quad' | 'rotation' | 'filter'>) => {
      const seq = ++renderCounterRef.current;
      latestSeqByPageRef.current.set(page.id, seq);
      dispatch({ type: 'SET_PAGE_STATUS', pageId: page.id, status: 'processing' });
      try {
        const raw = await rawLoader(page.previewSourceBlob);
        if (latestSeqByPageRef.current.get(page.id) !== seq) return;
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
        if (latestSeqByPageRef.current.get(page.id) !== seq) return;
        const previewBlob = await blobEncoder(processed, 'image/jpeg', 0.86);
        if (latestSeqByPageRef.current.get(page.id) !== seq) return;
        const previewUrl = URL.createObjectURL(previewBlob);
        const thumbUrl = URL.createObjectURL(previewBlob);
        dispatch({
          type: 'SET_RENDERED_PREVIEW',
          pageId: page.id,
          previewUrl,
          thumbnailUrl: thumbUrl,
          renderSeq: seq,
        });
      } catch (err) {
        if (err instanceof ProcessingCancelledError) return;
        if (latestSeqByPageRef.current.get(page.id) !== seq) return;
        dispatch({
          type: 'SET_PAGE_STATUS',
          pageId: page.id,
          status: 'error',
          errorMessage: 'Page processing failed. Retry or adjust crop.',
        });
        setAlertMessage('Page processing failed. Try applying the crop again.');
      }
    },
    [blobEncoder, dispatch, ownedProcessor, rawLoader],
  );

  const handleFilesSelected = useCallback(
    async (files: File[]) => {
      setCameraOpen(false);
      const { imported, errors } = await fileIngester(files);
      if (errors.length > 0) {
        setAlertMessage(errors.join(' '));
      }

      for (const item of imported) {
        const id = `page-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        let quad = cloneQuad(FALLBACK_QUAD);
        let usedFallback = true;
        try {
          const detection = await ownedProcessor.detectCorners(item.previewRaw);
          quad = detection.quad;
          usedFallback = detection.usedFallback;
        } catch {
          setAlertMessage('Auto-detect failed on one page. Adjust corners manually.');
        }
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
          renderSeq: 0,
          status: 'ready',
        };
        dispatch({ type: 'ADD_PAGE', page: newPage, switchToMode: 'crop' });
        if (usedFallback) {
          setPoliteMessage('Page added. Adjust corners if edges look off.');
        } else {
          setPoliteMessage('Page added.');
        }
        void renderPagePreview(newPage);
      }
    },
    [dispatch, fileIngester, ownedProcessor, renderPagePreview],
  );

  const handleAutoDetect = async () => {
    if (!activePage) return;
    try {
      const raw = await rawLoader(activePage.previewSourceBlob);
      const detection = await ownedProcessor.detectCorners(raw);
      dispatch({ type: 'UPDATE_QUAD', pageId: activePage.id, quad: detection.quad });
      setPoliteMessage(
        detection.usedFallback ? 'Reset corners to default margin.' : 'Document corners updated.',
      );
    } catch {
      setAlertMessage('Auto-detect failed. Adjust corners manually.');
    }
  };

  const handleQuadChange = (quad: Quad) => {
    if (!activePage) return;
    dispatch({ type: 'UPDATE_QUAD', pageId: activePage.id, quad });
  };

  const handleFilterChange = (filter: FilterSettings) => {
    if (!activePage) return;
    dispatch({ type: 'UPDATE_FILTER', pageId: activePage.id, filter });
    void renderPagePreview({ ...activePage, filter });
  };

  const handleRotatePage = (pageId: string) => {
    const target = state.pages.find((p) => p.id === pageId);
    if (!target) return;
    const nextRot = ((target.rotation + 90) % 360) as PageRecord['rotation'];
    dispatch({ type: 'ROTATE_PAGE', pageId, delta: 90 });
    void renderPagePreview({ ...target, rotation: nextRot });
  };

  const handleApplyCrop = () => {
    if (!activePage) return;
    dispatch({ type: 'SET_MODE', mode: 'enhance' });
    void renderPagePreview(activePage);
  };

  const flushPendingPolite = useCallback(() => {
    if (announceRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(announceRafRef.current);
      announceRafRef.current = null;
    }
    const pending = pendingPoliteRef.current;
    if (pending) {
      pendingPoliteRef.current = null;
      setPoliteMessage(pending);
    }
  }, []);

  const handleExportClose = useCallback(() => {
    setExportOpen(false);
    setExportError(null);
    flushPendingPolite();
  }, [flushPendingPolite]);

  const handleExport = async (req: ExportRequest) => {
    if (state.pages.length === 0 || isExportingRef.current) return;
    isExportingRef.current = true;
    setIsExporting(true);
    setExportError(null);
    setPoliteMessage('');
    pendingPoliteRef.current = null;
    try {
      const targetMime: 'image/jpeg' | 'image/png' =
        req.format === 'png' ? 'image/png' : 'image/jpeg';
      const assets: ExportPageAsset[] = [];

      for (const page of state.pages) {
        const fullRaw = await rawLoader(page.sourceBlob);
        const processed = await ownedProcessor.processPage({
          image: fullRaw,
          quad: page.quad,
          rotation: page.rotation,
          filter: page.filter,
          maxOutputEdge: MAX_SOURCE_EDGE,
        });
        const blob = await blobEncoder(processed, targetMime, req.quality / 100);
        const bytes = await readBlobBytes(blob);
        assets.push({
          width: processed.width,
          height: processed.height,
          bytes,
          mime: blob.type === 'image/png' ? 'image/png' : 'image/jpeg',
        });
      }

      if (req.format === 'pdf') {
        const { exportPdf, sanitizeFilename } = await import('./export/pdfExporter');
        const pdfBlob = await exportPdf(assets, { pageSize: req.pageSize });
        downloadBlob(pdfBlob, `${sanitizeFilename(req.filename)}.pdf`);
        pendingPoliteRef.current = 'PDF saved';
      } else {
        const { exportImages } = await import('./export/imageExporter');
        const imgResult = await exportImages(assets, {
          format: req.format,
          baseName: req.filename,
        });
        downloadBlob(imgResult.blob, imgResult.filename);
        pendingPoliteRef.current = req.format === 'png' ? 'PNG saved' : 'JPEG saved';
      }

      dispatch({ type: 'MARK_EXPORTED' });
      setExportOpen(false);
      if (typeof requestAnimationFrame === 'function') {
        announceRafRef.current = requestAnimationFrame(() => {
          announceRafRef.current = null;
          flushPendingPolite();
        });
      }
    } catch {
      pendingPoliteRef.current = null;
      setExportError('Export failed. Try lowering quality or exporting fewer pages.');
    } finally {
      isExportingRef.current = false;
      setIsExporting(false);
    }
  };

  const isAnyProcessing = state.pages.some((p) => p.status === 'processing') || isExporting;

  return (
    <div className={styles.app}>
      <TopBar
        pageCount={state.pages.length}
        isProcessing={isAnyProcessing}
        onOpenExport={() => {
          setExportError(null);
          setExportOpen(true);
        }}
        onResetSession={() => {
          latestSeqByPageRef.current.clear();
          setCameraOpen(false);
          dispatch({ type: 'RESET_SESSION' });
          setPoliteMessage('Session cleared');
        }}
      />
      <LiveAnnouncer
        politeMessage={politeMessage}
        alertMessage={alertMessage}
        onDismissAlert={() => setAlertMessage(null)}
      />

      <main className={styles.workbench}>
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
              status={activePage.status}
              errorMessage={activePage.errorMessage}
              onQuadChange={handleQuadChange}
              onRetryProcessing={() => void renderPagePreview(activePage)}
            />
            <InspectorRail
              mode={state.mode}
              filter={activePage.filter}
              onFilterChange={handleFilterChange}
              onEditCrop={() => dispatch({ type: 'SET_MODE', mode: 'crop' })}
              onApplyCrop={handleApplyCrop}
              onRotate={() => handleRotatePage(activePage.id)}
              onAutoDetect={() => void handleAutoDetect()}
              onFullFrame={() =>
                dispatch({
                  type: 'UPDATE_QUAD',
                  pageId: activePage.id,
                  quad: cloneQuad(FULL_QUAD),
                })
              }
            />
          </div>
        )}

        {!cameraOpen ? (
          <SessionFilmstrip
            pages={state.pages}
            activePageId={state.activePageId}
            onSelectPage={(pageId) => dispatch({ type: 'SELECT_PAGE', pageId })}
            onMovePage={(fromIndex, toIndex) =>
              dispatch({ type: 'REORDER_PAGE', fromIndex, toIndex })
            }
            onRotatePage={handleRotatePage}
            onDeletePage={(pageId) => {
              latestSeqByPageRef.current.delete(pageId);
              dispatch({ type: 'REMOVE_PAGE', pageId });
            }}
            onAddPhotos={(files) => void handleFilesSelected(files)}
            onOpenCamera={() => setCameraOpen(true)}
          />
        ) : null}
      </main>

      <ExportDialog
        open={exportOpen}
        pageCount={state.pages.length}
        isExporting={isExporting}
        errorMessage={exportError}
        onClose={handleExportClose}
        onExport={(req) => void handleExport(req)}
      />
    </div>
  );
}

/** Injectable DocuLens workbench root component wrapped in SessionProvider. */
export function DocuLensApp(props: DocuLensAppProps) {
  return (
    <SessionProvider>
      <DocuLensWorkbench {...props} />
    </SessionProvider>
  );
}

export default DocuLensApp;
