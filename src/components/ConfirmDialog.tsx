import { useEffect, useId, useRef } from 'react';
import styles from './ConfirmDialog.module.css';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  destructive?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

const PROGRAMMATIC_CLOSE_RETURN_VALUE = '__programmatic__';

/** Native modal confirmation `<dialog>` that always focuses the safe Cancel action on open. */
export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel,
  destructive = false,
  onCancel,
  onConfirm,
}: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const onCancelRef = useRef(onCancel);
  const titleId = useId();

  useEffect(() => {
    onCancelRef.current = onCancel;
  }, [onCancel]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      // Always place initial focus on the safe Cancel action
      cancelBtnRef.current?.focus();
    } else if (!open && dialog.open) {
      dialog.close(PROGRAMMATIC_CLOSE_RETURN_VALUE);
    }
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleClose = () => {
      const wasProgrammatic = dialog.returnValue === PROGRAMMATIC_CLOSE_RETURN_VALUE;
      dialog.returnValue = '';
      if (wasProgrammatic) return;
      onCancelRef.current();
    };
    dialog.addEventListener('close', handleClose);
    return () => dialog.removeEventListener('close', handleClose);
  }, []);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      {...({ closedby: 'closerequest' } as Record<string, string>)}
    >
      <div className={styles.inner}>
        <h1 id={titleId} className={styles.title}>
          {title}
        </h1>
        <p className={styles.message}>{message}</p>
        <div className={styles.actions}>
          <button
            ref={cancelBtnRef}
            type="button"
            className={styles.cancelBtn}
            onClick={() => {
              if (dialogRef.current?.open) {
                dialogRef.current.close();
              }
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            className={destructive ? styles.destructiveBtn : styles.confirmBtn}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </dialog>
  );
}
