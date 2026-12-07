/// <reference types="vite/client" />
import styles from './TopBar.module.css';

interface TopBarProps {
  pageCount: number;
  isProcessing: boolean;
  onOpenExport: () => void;
  onResetSession: () => void;
}

export function TopBar({ pageCount, isProcessing, onOpenExport, onResetSession }: TopBarProps) {
  const countLabel = pageCount === 1 ? '1 page' : `${pageCount} pages`;
  return (
    <header className={styles.header}>
      <div className={styles.brandGroup}>
        <h1 className={styles.title}>DocuLens</h1>
        {pageCount > 0 ? <span className={styles.count}>{countLabel}</span> : null}
        {isProcessing ? <progress className={styles.progress} aria-label="Processing page" /> : null}
      </div>
      <div className={styles.actions}>
        {pageCount > 0 ? (
          <>
            <button type="button" className={styles.secondaryBtn} onClick={onResetSession}>
              Clear session
            </button>
            <button
              type="button"
              className={styles.primaryBtn}
              onClick={onOpenExport}
              disabled={isProcessing}
            >
              Save PDF
            </button>
          </>
        ) : null}
      </div>
    </header>
  );
}
