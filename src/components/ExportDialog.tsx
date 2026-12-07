import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { ExportFormat, PdfPageSize } from '../export/pdfExporter';
import styles from './ExportDialog.module.css';

export interface ExportRequest {
  format: ExportFormat;
  pageSize: PdfPageSize;
  quality: number;
  filename: string;
}

interface ExportDialogProps {
  open: boolean;
  pageCount: number;
  isExporting: boolean;
  errorMessage?: string | null;
  onClose: () => void;
  onExport: (request: ExportRequest) => void;
}

function defaultDateFilename(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `doculens-${y}-${m}-${d}`;
}

/** Native modal `<dialog>` for configuring export format, PDF page size, JPEG quality, and filename. */
export function ExportDialog({
  open,
  pageCount,
  isExporting,
  errorMessage = null,
  onClose,
  onExport,
}: ExportDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const downloadBtnRef = useRef<HTMLButtonElement | null>(null);
  const onCloseRef = useRef(onClose);
  const titleId = useId();
  const formatId = useId();
  const sizeId = useId();
  const qualityId = useId();
  const nameId = useId();

  const [format, setFormat] = useState<ExportFormat>('pdf');
  const [pageSize, setPageSize] = useState<PdfPageSize>('auto');
  const [quality, setQuality] = useState(82);
  const [filename, setFilename] = useState(defaultDateFilename);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  // Sync open prop with native showModal() / close() and focus primary Download button on open
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      downloadBtnRef.current?.focus();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Reset returnValue on close and provide Safari light-dismiss fallback when closedBy is missing
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleClose = () => {
      dialog.returnValue = '';
      onCloseRef.current();
    };
    dialog.addEventListener('close', handleClose);

    let cleanupSafariFallback: (() => void) | undefined;
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      const onPointerDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e);
      };
      const onPointerUp = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e)) {
          dialog.close();
        }
        pressedOutside = false;
      };
      const onPointerCancel = () => {
        pressedOutside = false;
      };
      dialog.addEventListener('pointerdown', onPointerDown);
      dialog.addEventListener('pointerup', onPointerUp);
      dialog.addEventListener('pointercancel', onPointerCancel);
      cleanupSafariFallback = () => {
        dialog.removeEventListener('pointerdown', onPointerDown);
        dialog.removeEventListener('pointerup', onPointerUp);
        dialog.removeEventListener('pointercancel', onPointerCancel);
      };
    }

    return () => {
      dialog.removeEventListener('close', handleClose);
      cleanupSafariFallback?.();
    };
  }, []);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    onExport({ format, pageSize, quality, filename });
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className={styles.inner}>
        <div className={styles.header}>
          <h1 id={titleId} className={styles.title}>
            Export {pageCount === 1 ? '1 page' : `${pageCount} pages`}
          </h1>
          <button
            type="button"
            className={styles.closeBtn}
            onClick={() => dialogRef.current?.close()}
          >
            Close
          </button>
        </div>

        {errorMessage ? (
          <div role="alert" className={styles.errorAlert}>
            {errorMessage}
          </div>
        ) : null}

        <form onSubmit={handleSubmit} className={styles.field}>
          <div className={styles.field}>
            <label htmlFor={formatId} className={styles.label}>
              Format
            </label>
            <select
              id={formatId}
              className={styles.select}
              value={format}
              onChange={(e) => setFormat(e.target.value as ExportFormat)}
            >
              <option value="pdf">PDF (multi-page)</option>
              <option value="jpeg">JPEG {pageCount > 1 ? '(ZIP archive)' : ''}</option>
              <option value="png">PNG {pageCount > 1 ? '(ZIP archive)' : ''}</option>
            </select>
          </div>

          {format === 'pdf' ? (
            <div className={styles.field}>
              <label htmlFor={sizeId} className={styles.label}>
                Page size
              </label>
              <select
                id={sizeId}
                className={styles.select}
                value={pageSize}
                onChange={(e) => setPageSize(e.target.value as PdfPageSize)}
              >
                <option value="auto">Auto-fit (match scan aspect ratio)</option>
                <option value="a4">A4</option>
                <option value="letter">US Letter</option>
              </select>
            </div>
          ) : null}

          {format !== 'png' ? (
            <div className={styles.field}>
              <label htmlFor={qualityId} className={styles.label}>
                <span>JPEG quality</span>
                <span>{quality}%</span>
              </label>
              <input
                id={qualityId}
                type="range"
                min={50}
                max={95}
                step={1}
                value={quality}
                onChange={(e) => setQuality(Number(e.target.value))}
              />
            </div>
          ) : null}

          <div className={styles.field}>
            <label htmlFor={nameId} className={styles.label}>
              File name
            </label>
            <input
              id={nameId}
              type="text"
              className={styles.input}
              value={filename}
              onChange={(e) => setFilename(e.target.value)}
              required
            />
          </div>

          <div className={styles.footer}>
            <button
              type="button"
              className={styles.secondaryBtn}
              onClick={() => dialogRef.current?.close()}
            >
              Cancel
            </button>
            <button
              ref={downloadBtnRef}
              type="submit"
              className={styles.primaryBtn}
              autoFocus
              disabled={isExporting}
            >
              {isExporting ? 'Preparing...' : 'Download'}
            </button>
          </div>
        </form>
      </div>
    </dialog>
  );
}
