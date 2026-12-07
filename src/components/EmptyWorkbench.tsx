/// <reference types="vite/client" />
import { useId, useState, type DragEvent } from 'react';
import styles from './EmptyWorkbench.module.css';

interface EmptyWorkbenchProps {
  onOpenCamera: () => void;
  onFilesSelected: (files: File[]) => void;
}

export function EmptyWorkbench({ onOpenCamera, onFilesSelected }: EmptyWorkbenchProps) {
  const inputId = useId();
  const [dragging, setDragging] = useState(false);

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length > 0) onFilesSelected(files);
  };

  return (
    <div className={styles.stage}>
      <div
        className={`${styles.dropzone} ${dragging ? styles.dropzoneActive : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setDragging(false);
          }
        }}
        onDrop={handleDrop}
      >
        <h2 className={styles.heading}>Scan a document</h2>
        <p className={styles.copy}>
          Capture a page with your camera or drop JPG, PNG, or WebP photos here. Processed on your
          device. Files never leave your browser.
        </p>
        <div className={styles.actions}>
          <button type="button" className={styles.primaryBtn} onClick={onOpenCamera}>
            Open camera
          </button>
          <label htmlFor={inputId} className={styles.fileLabel}>
            Choose photos
          </label>
          <input
            id={inputId}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            multiple
            className={styles.hiddenInput}
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = '';
              if (files.length > 0) onFilesSelected(files);
            }}
          />
        </div>
      </div>
    </div>
  );
}
