interface LiveAnnouncerProps {
  politeMessage: string;
  alertMessage: string | null;
  onDismissAlert: () => void;
}

export function LiveAnnouncer({ politeMessage, alertMessage, onDismissAlert }: LiveAnnouncerProps) {
  return (
    <>
      <div role="status" aria-live="polite" aria-atomic="true" className="visually-hidden">
        {politeMessage}
      </div>
      {alertMessage ? (
        <div
          role="alert"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.75rem',
            padding: '0.625rem 1rem',
            background: 'var(--alert-surface)',
            borderBottom: '1px solid var(--alert-crimson)',
            color: 'var(--ink-primary)',
          }}
        >
          <span>
            <strong style={{ color: 'var(--alert-crimson)' }}>Notice: </strong>
            {alertMessage}
          </span>
          <button
            type="button"
            onClick={onDismissAlert}
            style={{
              background: 'transparent',
              border: '1px solid var(--border-control)',
              borderRadius: 'var(--radius-sm)',
              padding: '0.25rem 0.625rem',
            }}
          >
            Dismiss
          </button>
        </div>
      ) : null}
    </>
  );
}
