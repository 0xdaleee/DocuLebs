import { useId, useState } from 'react';
import type { DocumentSummary, StoredFolder } from '../storage/libraryDb';
import type { StorageUsageInfo } from '../storage/storageEstimate';
import styles from './LibraryView.module.css';

export type LibraryFolderFilter = 'all' | 'unfiled' | string;

export interface LibraryViewProps {
  documents: DocumentSummary[];
  folders: StoredFolder[];
  coverUrls: Partial<Record<string, string>>;
  storageUsage: StorageUsageInfo | null;
  onNewScan: () => void;
  onOpenDocument: (docId: string) => void;
  onRenameDocument: (doc: DocumentSummary) => void;
  onMoveDocument: (doc: DocumentSummary) => void;
  onDuplicateDocument: (doc: DocumentSummary) => void;
  onDeleteDocument: (doc: DocumentSummary) => void;
  onCreateFolder: () => void;
  onDeleteFolder: (folder: StoredFolder) => void;
}

const currentYearDateFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
});

const otherYearDateFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

function formatShortDate(timestamp: number): string {
  if (!Number.isFinite(timestamp)) return '';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  return date.getFullYear() === new Date().getFullYear()
    ? currentYearDateFormatter.format(date)
    : otherYearDateFormatter.format(date);
}

/** Optical archival library index with folder rail/chips, instant search, accessible `<article>` cards, and storage bar. */
export function LibraryView({
  documents,
  folders,
  coverUrls,
  storageUsage,
  onNewScan,
  onOpenDocument,
  onRenameDocument,
  onMoveDocument,
  onDuplicateDocument,
  onDeleteDocument,
  onCreateFolder,
  onDeleteFolder,
}: LibraryViewProps) {
  const searchId = useId();
  const [activeFolder, setActiveFolder] = useState<LibraryFolderFilter>('all');
  const [query, setQuery] = useState('');

  const folderById = new Map(folders.map((folder) => [folder.id, folder]));

  // Fall back to 'all' if the currently selected custom folder was removed
  const effectiveFolder: LibraryFolderFilter =
    activeFolder === 'all' || activeFolder === 'unfiled' || folderById.has(activeFolder)
      ? activeFolder
      : 'all';

  let unfiledCount = 0;
  const folderCounts = new Map<string, number>();
  for (const folder of folders) {
    folderCounts.set(folder.id, 0);
  }
  for (const doc of documents) {
    if (doc.folderId && folderCounts.has(doc.folderId)) {
      folderCounts.set(doc.folderId, (folderCounts.get(doc.folderId) ?? 0) + 1);
    } else {
      unfiledCount += 1;
    }
  }

  const normalizedQuery = query.trim().toLowerCase();
  const filteredDocs = documents.filter((doc) => {
    if (effectiveFolder === 'unfiled') {
      if (doc.folderId !== null && folderById.has(doc.folderId)) return false;
    } else if (effectiveFolder !== 'all') {
      if (doc.folderId !== effectiveFolder) return false;
    }

    if (!normalizedQuery) return true;
    if (doc.title.toLowerCase().includes(normalizedQuery)) return true;
    const folder = doc.folderId ? folderById.get(doc.folderId) : undefined;
    return folder ? folder.name.toLowerCase().includes(normalizedQuery) : false;
  });

  const storagePercent =
    storageUsage?.quotaBytes && storageUsage.quotaBytes > 0
      ? storageUsage.usageBytes <= 0
        ? 0
        : Math.min(100, Math.max(2, (storageUsage.usageBytes / storageUsage.quotaBytes) * 100))
      : null;

  return (
    <div className={styles.library}>
      <div className={styles.layout}>
        <div className={styles.rail}>
          <h2 className={styles.railHeading}>Folders</h2>
          <nav aria-label="Folders" className={styles.folderNav}>
            <ul className={styles.folderList} role="list">
              <li className={styles.folderItem}>
                <button
                  type="button"
                  className={styles.folderBtn}
                  aria-current={effectiveFolder === 'all' ? 'page' : undefined}
                  onClick={() => setActiveFolder('all')}
                >
                  <span className={styles.folderName}>All scans</span>
                  <span className={styles.folderCount}>{documents.length}</span>
                </button>
              </li>
              <li className={styles.folderItem}>
                <button
                  type="button"
                  className={styles.folderBtn}
                  aria-current={effectiveFolder === 'unfiled' ? 'page' : undefined}
                  onClick={() => setActiveFolder('unfiled')}
                >
                  <span className={styles.folderName}>Unfiled</span>
                  <span className={styles.folderCount}>{unfiledCount}</span>
                </button>
              </li>
              {folders.map((folder) => {
                const isCurrent = effectiveFolder === folder.id;
                const count = folderCounts.get(folder.id) ?? 0;
                return (
                  <li key={folder.id} className={styles.folderItem}>
                    <div className={styles.folderRow}>
                      <button
                        type="button"
                        className={styles.folderBtn}
                        aria-current={isCurrent ? 'page' : undefined}
                        onClick={() => setActiveFolder(folder.id)}
                      >
                        <span className={styles.folderName}>{folder.name}</span>
                        <span className={styles.folderCount}>{count}</span>
                      </button>
                      <button
                        type="button"
                        className={styles.folderDeleteBtn}
                        aria-label={`Delete folder ${folder.name}`}
                        onClick={() => onDeleteFolder(folder)}
                      >
                        <span aria-hidden="true">×</span>
                      </button>
                    </div>
                  </li>
                );
              })}
              <li className={styles.folderItem}>
                <button type="button" className={styles.newFolderBtn} onClick={onCreateFolder}>
                  New folder
                </button>
              </li>
            </ul>
          </nav>
        </div>

        <div className={styles.content}>
          <div className={styles.toolbar}>
            <div className={styles.searchGroup}>
              <form
                role="search"
                className={styles.searchForm}
                onSubmit={(e) => e.preventDefault()}
              >
                <label htmlFor={searchId} className={styles.searchLabel}>
                  Search scans
                </label>
                <input
                  id={searchId}
                  name="q"
                  type="search"
                  className={styles.searchInput}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Filter by title or folder"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                />
              </form>
            </div>
          </div>

          {documents.length === 0 ? (
            <div className={styles.emptyState}>
              <h2 className={styles.emptyHeading}>No saved scans yet</h2>
              <p className={styles.emptyCopy}>
                Capture a page or import photos to save documents locally on this device.
              </p>
              <button type="button" className={styles.primaryBtn} onClick={onNewScan}>
                New scan
              </button>
            </div>
          ) : filteredDocs.length === 0 ? (
            <div className={styles.emptyState}>
              <h2 className={styles.emptyHeading}>No matching scans</h2>
              <p className={styles.emptyCopy}>
                No scans match the current folder or search filter.
              </p>
              <button
                type="button"
                className={styles.secondaryBtn}
                onClick={() => {
                  setActiveFolder('all');
                  setQuery('');
                }}
              >
                Clear filters
              </button>
            </div>
          ) : (
            <>
              <h2 className={styles.srOnly}>Saved scans</h2>
              <div className={styles.cardGrid}>
                {filteredDocs.map((doc) => {
                  const coverUrl = coverUrls[doc.id];
                  const folder = doc.folderId ? folderById.get(doc.folderId) : undefined;
                  const pageLabel = doc.pageCount === 1 ? '1 page' : `${doc.pageCount} pages`;
                  const dateLabel = formatShortDate(doc.updatedAt);

                  return (
                    <article key={doc.id} className={styles.card}>
                      {coverUrl ? (
                        <img src={coverUrl} alt="" className={styles.cardCover} />
                      ) : (
                        <div className={styles.cardPlaceholder} aria-hidden="true">
                          <svg
                            className={styles.placeholderGlyph}
                            viewBox="0 0 48 64"
                            aria-hidden="true"
                          >
                            <path
                              d="M8 6h22l10 10v42H8V6Z"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2"
                            />
                            <path
                              d="M30 6v10h10M14 26h20M14 34h20M14 42h14"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2"
                              strokeLinecap="round"
                            />
                          </svg>
                        </div>
                      )}

                      <h3 className={styles.cardTitle}>
                        <button
                          type="button"
                          className={styles.cardTrigger}
                          onClick={() => onOpenDocument(doc.id)}
                        >
                          {doc.title}
                        </button>
                      </h3>

                      <p className={styles.meta}>
                        <span>{pageLabel}</span>
                        {dateLabel ? <span>{dateLabel}</span> : null}
                        {effectiveFolder === 'all' && folder ? (
                          <span className={styles.folderTag}>{folder.name}</span>
                        ) : null}
                      </p>

                      <footer className={styles.cardFooter}>
                        <button
                          type="button"
                          className={styles.cardActionBtn}
                          aria-label={`Rename ${doc.title}`}
                          onClick={() => onRenameDocument(doc)}
                        >
                          Rename
                        </button>
                        <button
                          type="button"
                          className={styles.cardActionBtn}
                          aria-label={`Move ${doc.title}`}
                          onClick={() => onMoveDocument(doc)}
                        >
                          Move
                        </button>
                        <button
                          type="button"
                          className={styles.cardActionBtn}
                          aria-label={`Duplicate ${doc.title}`}
                          onClick={() => onDuplicateDocument(doc)}
                        >
                          Duplicate
                        </button>
                        <button
                          type="button"
                          className={`${styles.cardActionBtn} ${styles.cardDeleteBtn}`}
                          aria-label={`Delete ${doc.title}`}
                          onClick={() => onDeleteDocument(doc)}
                        >
                          Delete
                        </button>
                      </footer>
                    </article>
                  );
                })}
              </div>
            </>
          )}
        </div>

        {storageUsage ? (
          <div className={styles.storageBar}>
            <p className={styles.storageText}>{storageUsage.formatted}</p>
            {storagePercent !== null ? (
              <div className={styles.storageTrack} aria-hidden="true">
                <div className={styles.storageFill} style={{ inlineSize: `${storagePercent}%` }} />
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
