/// <reference types="vite/client" />
import type { SaveStatus } from '../state/sessionStore';
import styles from './TopBar.module.css';

export interface TopBarProps {
  view?: 'library' | 'workbench';
  pageCount?: number;
  isProcessing?: boolean;
  exportDisabled?: boolean;
  onOpenExport?: () => void;
  onExportClick?: () => void;
  onResetSession?: () => void;
  onClearSession?: () => void;
  isOffline?: boolean;
  canInstall?: boolean;
  onInstall?: () => void;
  onNewScan?: () => void;
  showLibraryBack?: boolean;
  onBackToLibrary?: () => void;
  documentTitle?: string;
  onRenameTitle?: (title: string) => void;
  saveStatus?: SaveStatus;
}

/** Persistent compact application bar adapting cleanly between Library and Workbench modes. */
export function TopBar({
  view = 'workbench',
  pageCount = 0,
  isProcessing = false,
  exportDisabled,
  onOpenExport,
  onExportClick,
  onResetSession,
  onClearSession,
  isOffline = false,
  canInstall = false,
  onInstall,
  onNewScan,
  showLibraryBack = false,
  onBackToLibrary,
  documentTitle,
  onRenameTitle,
  saveStatus = 'idle',
}: TopBarProps) {
  const countLabel = pageCount === 1 ? '1 page' : `${pageCount} pages`;
  const isExportDisabled = exportDisabled ?? isProcessing;
  const handleExport = onExportClick ?? onOpenExport;
  const handleClear = onClearSession ?? onResetSession;

  const saveLabel =
    saveStatus === 'saving' ? 'Saving...' : saveStatus === 'saved' ? 'Saved locally' : null;

  return (
    <header className={styles.header}>
      <div className={styles.brandGroup}>
        {view === 'workbench' && showLibraryBack && onBackToLibrary ? (
          <button type="button" className={styles.backBtn} onClick={onBackToLibrary}>
            ← Library
          </button>
        ) : null}

        <h1 className={styles.title}>DocuLens</h1>

        {view === 'workbench' && pageCount > 0 ? (
          <>
            {onRenameTitle ? (
              <input
                type="text"
                aria-label="Document title"
                className={styles.titleInput}
                value={documentTitle ?? ''}
                onChange={(e) => onRenameTitle(e.target.value)}
                placeholder="Untitled scan"
              />
            ) : null}
            <span className={styles.count}>{countLabel}</span>
            {saveLabel ? <span className={styles.saveStatus}>{saveLabel}</span> : null}
          </>
        ) : null}

        {view === 'workbench' && isProcessing ? (
          <progress className={styles.progress} aria-label="Processing page" />
        ) : null}
      </div>

      <div className={styles.actions}>
        {isOffline ? <span className={styles.offlinePill}>Offline — saving locally</span> : null}

        {canInstall && onInstall ? (
          <button type="button" className={styles.secondaryBtn} onClick={onInstall}>
            Install app
          </button>
        ) : null}

        {view === 'library' ? (
          onNewScan ? (
            <button type="button" className={styles.primaryBtn} onClick={onNewScan}>
              New scan
            </button>
          ) : null
        ) : pageCount > 0 ? (
          <>
            {handleClear ? (
              <button type="button" className={styles.secondaryBtn} onClick={handleClear}>
                Clear session
              </button>
            ) : null}
            {handleExport ? (
              <button
                type="button"
                className={styles.primaryBtn}
                onClick={handleExport}
                disabled={isExportDisabled}
              >
                Save PDF
              </button>
            ) : null}
          </>
        ) : null}
      </div>
    </header>
  );
}
