import { useId } from 'react';
import type { PageRecord } from '../state/sessionStore';
import styles from './SessionFilmstrip.module.css';

interface SessionFilmstripProps {
  pages: PageRecord[];
  activePageId: string | null;
  onSelectPage: (pageId: string) => void;
  onMovePage: (fromIndex: number, toIndex: number) => void;
  onRotatePage: (pageId: string) => void;
  onDeletePage: (pageId: string) => void;
  onAddPhotos: (files: File[]) => void;
  onOpenCamera: () => void;
}

/** Horizontal scroll-snap filmstrip for selecting, reordering, rotating, and removing scanned pages. */
export function SessionFilmstrip({
  pages,
  activePageId,
  onSelectPage,
  onMovePage,
  onRotatePage,
  onDeletePage,
  onAddPhotos,
  onOpenCamera,
}: SessionFilmstripProps) {
  const addInputId = useId();
  if (pages.length === 0) return null;

  return (
    <section className={styles.strip} aria-label="Scanned pages">
      <div className={styles.addGroup}>
        <button type="button" className={styles.addBtn} onClick={onOpenCamera}>
          Scan page
        </button>
        <label htmlFor={addInputId} className={styles.addBtn}>
          Add photos
        </label>
        <input
          id={addInputId}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          multiple
          className={styles.hiddenInput}
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = '';
            if (files.length > 0) onAddPhotos(files);
          }}
        />
      </div>

      <ol className={styles.scroller} role="list">
        {pages.map((page, index) => {
          const isActive = page.id === activePageId;
          const pageLabel = `Page ${index + 1}`;
          return (
            <li
              key={page.id}
              className={`${styles.card} ${isActive ? styles.cardActive : ''}`}
              draggable
              onDragStart={(e) => e.dataTransfer.setData('text/plain', String(index))}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const raw = e.dataTransfer.getData('text/plain').trim();
                if (raw === '' || !/^\d+$/.test(raw)) return;
                const from = Number(raw);
                if (from >= 0 && from < pages.length && from !== index) {
                  onMovePage(from, index);
                }
              }}
            >
              <button
                type="button"
                className={styles.thumbBtn}
                aria-current={isActive ? 'page' : undefined}
                aria-label={`Select ${pageLabel}`}
                onClick={() => onSelectPage(page.id)}
              >
                {page.thumbnailUrl ? (
                  <img src={page.thumbnailUrl} alt={pageLabel} className={styles.thumbImg} />
                ) : (
                  <span className={styles.thumbPlaceholder}>{index + 1}</span>
                )}
                <span className={styles.pageNum}>{index + 1}</span>
              </button>

              <div className={styles.cardActions}>
                <button
                  type="button"
                  className={styles.miniBtn}
                  aria-label={`Move page ${index + 1} left`}
                  disabled={index === 0}
                  onClick={() => onMovePage(index, index - 1)}
                >
                  ←
                </button>
                <button
                  type="button"
                  className={styles.miniBtn}
                  aria-label={`Move page ${index + 1} right`}
                  disabled={index === pages.length - 1}
                  onClick={() => onMovePage(index, index + 1)}
                >
                  →
                </button>
                <button
                  type="button"
                  className={styles.miniBtn}
                  aria-label={`Rotate page ${index + 1}`}
                  onClick={() => onRotatePage(page.id)}
                >
                  ↻
                </button>
                <button
                  type="button"
                  className={`${styles.miniBtn} ${styles.deleteBtn}`}
                  aria-label={`Delete page ${index + 1}`}
                  onClick={() => onDeletePage(page.id)}
                >
                  ×
                </button>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
