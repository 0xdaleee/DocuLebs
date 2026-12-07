import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { StoredFolder } from '../storage/libraryDb';
import styles from './InputDialog.module.css';

interface InputDialogProps {
  open: boolean;
  mode: 'text' | 'folder-select';
  title: string;
  label: string;
  initialValue?: string;
  initialFolderId?: string | null;
  folders?: StoredFolder[];
  submitLabel: string;
  errorMessage?: string | null;
  onClose: () => void;
  onSubmit: (value: string) => void;
}

/** Native modal `<dialog>` supporting single-line text input or folder selection with Safari light-dismiss fallback. */
export function InputDialog({
  open,
  mode,
  title,
  label,
  initialValue = '',
  initialFolderId = null,
  folders = [],
  submitLabel,
  errorMessage = null,
  onClose,
  onSubmit,
}: InputDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const selectRef = useRef<HTMLSelectElement | null>(null);
  const onCloseRef = useRef(onClose);
  // Distinguishes parent-driven open={false} closes from user-initiated Close/Cancel/Escape/backdrop closes
  const programmaticCloseRef = useRef(false);
  const titleId = useId();
  const fieldId = useId();
  const errorId = useId();

  const [value, setValue] = useState(initialValue);
  const [selectedFolder, setSelectedFolder] = useState(initialFolderId ?? '');

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (open) {
      setValue(initialValue);
      setSelectedFolder(initialFolderId ?? '');
    }
  }, [open, initialValue, initialFolderId]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      programmaticCloseRef.current = false;
      dialog.showModal();
      if (mode === 'text') inputRef.current?.focus();
      else selectRef.current?.focus();
    } else if (!open && dialog.open) {
      programmaticCloseRef.current = true;
      dialog.close();
    }
  }, [open, mode]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleClose = () => {
      dialog.returnValue = '';
      if (programmaticCloseRef.current) {
        programmaticCloseRef.current = false;
        return;
      }
      onCloseRef.current();
    };
    dialog.addEventListener('close', handleClose);

    let cleanupSafariFallback: (() => void) | undefined;
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        if (e.target !== dialog) return false;
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      const onDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e);
      };
      const onUp = (e: PointerEvent) => {
        if (dialog.open && pressedOutside && isOutside(e)) dialog.close();
        pressedOutside = false;
      };
      const onCancel = () => {
        pressedOutside = false;
      };
      dialog.addEventListener('pointerdown', onDown);
      dialog.addEventListener('pointerup', onUp);
      dialog.addEventListener('pointercancel', onCancel);
      cleanupSafariFallback = () => {
        dialog.removeEventListener('pointerdown', onDown);
        dialog.removeEventListener('pointerup', onUp);
        dialog.removeEventListener('pointercancel', onCancel);
      };
    }

    return () => {
      dialog.removeEventListener('close', handleClose);
      cleanupSafariFallback?.();
    };
  }, []);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (mode === 'text') {
      onSubmit(value.trim());
    } else {
      onSubmit(selectedFolder);
    }
  };

  const errorAriaProps = errorMessage
    ? { 'aria-invalid': 'true' as const, 'aria-describedby': errorId }
    : {};

  const handleUserClose = () => {
    if (dialogRef.current?.open) {
      dialogRef.current.close();
    }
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
            {title}
          </h1>
          <button
            type="button"
            className={styles.secondaryBtn}
            onClick={handleUserClose}
          >
            Close
          </button>
        </div>

        <form onSubmit={handleSubmit} className={styles.field}>
          <label htmlFor={fieldId} className={styles.label}>
            {label}
          </label>
          {mode === 'text' ? (
            <input
              ref={inputRef}
              id={fieldId}
              type="text"
              className={styles.input}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              {...errorAriaProps}
            />
          ) : (
            <select
              ref={selectRef}
              id={fieldId}
              className={styles.select}
              value={selectedFolder}
              onChange={(e) => setSelectedFolder(e.target.value)}
              {...errorAriaProps}
            >
              <option value="">Unfiled</option>
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          )}

          {errorMessage ? (
            <p id={errorId} className={styles.error}>
              {errorMessage}
            </p>
          ) : null}

          <div className={styles.actions}>
            <button
              type="button"
              className={styles.secondaryBtn}
              onClick={handleUserClose}
            >
              Cancel
            </button>
            <button type="submit" className={styles.primaryBtn}>
              {submitLabel}
            </button>
          </div>
        </form>
      </div>
    </dialog>
  );
}
