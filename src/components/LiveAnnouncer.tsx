import styles from './LiveAnnouncer.module.css';

interface LiveAnnouncerProps {
  politeMessage: string;
  alertMessage: string | null;
  onDismissAlert: () => void;
}

/** Persistent polite status live region (visible pill when non-empty) and dismissible error alert banner. */
export function LiveAnnouncer({ politeMessage, alertMessage, onDismissAlert }: LiveAnnouncerProps) {
  return (
    <>
      <div role="status" aria-live="polite" aria-atomic="true" className={styles.statusRegion}>
        {politeMessage ? <span className={styles.statusPill}>{politeMessage}</span> : null}
      </div>
      {alertMessage ? (
        <div role="alert" className={styles.alertBanner}>
          <span>
            <strong className={styles.alertLabel}>Notice: </strong>
            {alertMessage}
          </span>
          <button type="button" onClick={onDismissAlert} className={styles.dismissBtn}>
            Dismiss
          </button>
        </div>
      ) : null}
    </>
  );
}
