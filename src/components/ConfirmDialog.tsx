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
  // Distinguishes parent-driven open={false} closes from user-initiated Cancel/Escape closes
  const programmaticCloseRef = useRef(false);
  const titleId = useId();

  useEffect(() => {
    onCancelRef.current = onCancel;
  }, [onCancel]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      programmaticCloseRef.current = false;
      dialog.showModal();
      // Always place initial focus on the safe Cancel action
      cancelBtnRef.current?.focus();
    } else if (!open && dialog.open) {
      programmaticCloseRef.current = true;
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleClose = () => {
      dialog.returnValue = '';
      if (programmaticCloseRef.current) {
        programmaticCloseRef.current = false;
        return;
      }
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
