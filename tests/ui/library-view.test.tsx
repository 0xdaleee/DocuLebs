import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LibraryView, type LibraryFolderFilter } from '../../src/components/LibraryView';
import type { DocumentSummary, StoredFolder } from '../../src/storage/libraryDb';

afterEach(() => cleanup());

const CURRENT_YEAR = new Date().getFullYear();
const PRIOR_YEAR = CURRENT_YEAR - 2;

const folders: StoredFolder[] = [
  { id: 'f-calc', name: 'Calculus', createdAt: 1 },
  { id: 'f-rec', name: 'Receipts', createdAt: 2 },
];

const docs: DocumentSummary[] = [
  {
    id: 'd1',
    title: 'Calc HW4',
    folderId: 'f-calc',
    createdAt: 1000,
    updatedAt: new Date(CURRENT_YEAR, 11, 7).getTime(),
    pageCount: 3,
    coverBlobKey: 'p1:thumb',
    coverBlob: null,
    pages: [],
  },
  {
    id: 'd2',
    title: 'Grocery Receipt',
    folderId: null,
    createdAt: 2000,
    updatedAt: new Date(CURRENT_YEAR, 11, 6).getTime(),
    pageCount: 1,
    coverBlobKey: null,
    coverBlob: null,
    pages: [],
  },
];

function renderLibrary(overrides: Partial<React.ComponentProps<typeof LibraryView>> = {}) {
  const props: React.ComponentProps<typeof LibraryView> = {
    documents: docs,
    folders,
    coverUrls: {},
    storageUsage: {
      usageBytes: 14_900_000,
      quotaBytes: null,
      formatted: '14.2 MB stored on this device',
    },
    onNewScan: vi.fn(),
    onOpenDocument: vi.fn(),
    onRenameDocument: vi.fn(),
    onMoveDocument: vi.fn(),
    onDuplicateDocument: vi.fn(),
    onDeleteDocument: vi.fn(),
    onCreateFolder: vi.fn(),
    onDeleteFolder: vi.fn(),
    ...overrides,
  };

  return { props, ...render(<LibraryView {...props} />) };
}

describe('LibraryView', () => {
  it('filters by folder and search query, renders accessible <article> cards, and invokes actions', async () => {
    const user = userEvent.setup();
    const onOpenDocument = vi.fn();
    const onDeleteDocument = vi.fn();
    const onCreateFolder = vi.fn();

    renderLibrary({ onOpenDocument, onDeleteDocument, onCreateFolder });

    expect(screen.getByText('14.2 MB stored on this device')).toBeInTheDocument();
    expect(screen.getAllByRole('article')).toHaveLength(2);

    // Filter by folder
    await user.click(screen.getByRole('button', { name: /^Calculus/i }));
    expect(screen.getAllByRole('article')).toHaveLength(1);
    expect(screen.getByText('Calc HW4')).toBeInTheDocument();

    // Reset to All scans and search by title
    await user.click(screen.getByRole('button', { name: /^All scans/i }));
    await user.type(screen.getByRole('searchbox', { name: 'Search scans' }), 'Grocery');
    expect(screen.getAllByRole('article')).toHaveLength(1);
    expect(screen.getByText('Grocery Receipt')).toBeInTheDocument();

    // Open & Delete document actions
    await user.click(screen.getByRole('button', { name: 'Grocery Receipt' }));
    expect(onOpenDocument).toHaveBeenCalledWith('d2');

    await user.click(screen.getByRole('button', { name: 'Delete Grocery Receipt' }));
    expect(onDeleteDocument).toHaveBeenCalledWith(docs[1]);

    await user.click(screen.getByRole('button', { name: 'New folder' }));
    expect(onCreateFolder).toHaveBeenCalledTimes(1);
  });

  it('filters Unfiled documents and displays accurate folder counts', async () => {
    const user = userEvent.setup();
    renderLibrary();

    const foldersNav = screen.getByRole('navigation', { name: 'Folders' });
    const allBtn = within(foldersNav).getByRole('button', { name: /^All scans/i });
    const unfiledBtn = within(foldersNav).getByRole('button', { name: /^Unfiled/i });
    const calcBtn = within(foldersNav).getByRole('button', { name: /^Calculus/i });
    const receiptsBtn = within(foldersNav).getByRole('button', { name: /^Receipts/i });

    expect(allBtn).toHaveAttribute('aria-current', 'page');
    expect(allBtn).toHaveTextContent('2');
    expect(unfiledBtn).toHaveTextContent('1');
    expect(calcBtn).toHaveTextContent('1');
    expect(receiptsBtn).toHaveTextContent('0');

    await user.click(unfiledBtn);
    expect(unfiledBtn).toHaveAttribute('aria-current', 'page');
    expect(allBtn).not.toHaveAttribute('aria-current');
    expect(screen.getAllByRole('article')).toHaveLength(1);
    expect(screen.getByText('Grocery Receipt')).toBeInTheDocument();
  });

  it('searches case-insensitively by folder name and clears filters from the no-matches state', async () => {
    const user = userEvent.setup();
    renderLibrary();

    const searchInput = screen.getByRole('searchbox', { name: 'Search scans' });
    await user.type(searchInput, 'calculus');

    expect(screen.getAllByRole('article')).toHaveLength(1);
    expect(screen.getByText('Calc HW4')).toBeInTheDocument();

    await user.clear(searchInput);
    await user.type(searchInput, 'nonexistent query');

    expect(screen.queryAllByRole('article')).toHaveLength(0);
    expect(screen.getByText('No matching scans')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(searchInput).toHaveValue('');
    expect(screen.getByRole('button', { name: /^All scans/i })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.getAllByRole('article')).toHaveLength(2);
  });

  it('invokes Rename, Move, Duplicate, and Delete actions with the matching document without opening it', async () => {
    const user = userEvent.setup();
    const onOpenDocument = vi.fn();
    const onRenameDocument = vi.fn();
    const onMoveDocument = vi.fn();
    const onDuplicateDocument = vi.fn();
    const onDeleteDocument = vi.fn();

    renderLibrary({
      onOpenDocument,
      onRenameDocument,
      onMoveDocument,
      onDuplicateDocument,
      onDeleteDocument,
    });

    await user.click(screen.getByRole('button', { name: 'Rename Calc HW4' }));
    expect(onRenameDocument).toHaveBeenCalledWith(docs[0]);

    await user.click(screen.getByRole('button', { name: 'Move Calc HW4' }));
    expect(onMoveDocument).toHaveBeenCalledWith(docs[0]);

    await user.click(screen.getByRole('button', { name: 'Duplicate Calc HW4' }));
    expect(onDuplicateDocument).toHaveBeenCalledWith(docs[0]);

    await user.click(screen.getByRole('button', { name: 'Delete Calc HW4' }));
    expect(onDeleteDocument).toHaveBeenCalledWith(docs[0]);

    expect(onOpenDocument).not.toHaveBeenCalled();
    expect(screen.getByRole('search')).toBeInTheDocument();
  });

  it('triggers onDeleteFolder without nesting buttons and falls back to All scans when active folder is deleted', async () => {
    const user = userEvent.setup();
    const onDeleteFolder = vi.fn();
    const { props, rerender } = renderLibrary({ onDeleteFolder });

    await user.click(screen.getByRole('button', { name: /^Calculus/i }));
    expect(screen.getAllByRole('article')).toHaveLength(1);

    const deleteFolderBtn = screen.getByRole('button', { name: 'Delete folder Calculus' });
    expect(deleteFolderBtn.parentElement?.closest('button')).toBeNull();

    await user.click(deleteFolderBtn);
    expect(onDeleteFolder).toHaveBeenCalledWith(folders[0]);

    // Simulate folder removal by parent while it was selected
    const remainingFolders = folders.filter((f) => f.id !== 'f-calc');
    const updatedDocs = docs.map((d) =>
      d.folderId === 'f-calc' ? { ...d, folderId: null } : d,
    );
    rerender(
      <LibraryView {...props} folders={remainingFolders} documents={updatedDocs} />,
    );

    const filterCheck: LibraryFolderFilter = 'all';
    expect(filterCheck).toBe('all');
    expect(screen.getByRole('button', { name: /^All scans/i })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.getAllByRole('article')).toHaveLength(2);
  });

  it('renders cover images vs matte placeholders and separate metadata spans without middle dots', () => {
    const priorYearDoc: DocumentSummary = {
      ...docs[1],
      id: 'd3',
      title: 'Archive Tax Form',
      updatedAt: new Date(PRIOR_YEAR, 11, 7).getTime(),
    };

    renderLibrary({
      documents: [...docs, priorYearDoc],
      coverUrls: { d1: 'blob:cover-d1' },
    });

    const articles = screen.getAllByRole('article');
    expect(articles).toHaveLength(3);

    const firstImg = articles[0].querySelector('img');
    expect(firstImg).not.toBeNull();
    expect(firstImg).toHaveAttribute('src', 'blob:cover-d1');
    expect(firstImg).toHaveAttribute('alt', '');

    expect(articles[1].querySelector('img')).toBeNull();
    const placeholder = articles[1].firstElementChild;
    expect(placeholder).toHaveAttribute('aria-hidden', 'true');

    // Separate spans for page count and date, zero middle dots
    const metaParagraphs = articles.map((a) => a.querySelector('p'));
    expect(metaParagraphs[0]?.textContent).not.toContain('·');
    expect(metaParagraphs[1]?.textContent).not.toContain('·');
    expect(metaParagraphs[2]?.textContent).not.toContain('·');
    expect(within(articles[0]).getByText('3 pages')).toBeInTheDocument();
    expect(within(articles[1]).getByText('1 page')).toBeInTheDocument();
    expect(within(articles[0]).getByText('Dec 7')).toBeInTheDocument();
    expect(within(articles[1]).getByText('Dec 6')).toBeInTheDocument();
    expect(within(articles[2]).getByText(`Dec 7, ${PRIOR_YEAR}`)).toBeInTheDocument();
  });

  it('renders empty library state when documents are empty and hides storage bar when storageUsage is null', async () => {
    const user = userEvent.setup();
    const onNewScan = vi.fn();

    renderLibrary({
      documents: [],
      storageUsage: null,
      onNewScan,
    });

    expect(screen.getByText('No saved scans yet')).toBeInTheDocument();
    expect(screen.queryByText(/stored on this device/i)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'New scan' }));
    expect(onNewScan).toHaveBeenCalledTimes(1);
  });

  it('adheres to Modern Web Guidance CSS patterns and only references defined design tokens', () => {
    const css = readFileSync(resolve('src/components/LibraryView.module.css'), 'utf8');
    const tokensCss = readFileSync(resolve('src/styles/tokens.css'), 'utf8');

    expect(css).toMatch(/container:\s*library\s*\/\s*inline-size/);
    expect(css).toMatch(/@container\s+library\s*\(inline-size\s*>\s*56rem\)/);
    expect(css).toMatch(/scroll-snap-type:\s*x\s+mandatory/);
    expect(css).toMatch(/\.cardTrigger::after/);
    expect(css).toMatch(/\.card:has\(\.cardTrigger:focus-visible\)/);
    expect(css).toMatch(/@media\s*\(hover:\s*none\)/);
    expect(css).toMatch(/font-variant-numeric:\s*tabular-nums/);
    expect(css).toMatch(/\.folderDeleteBtn\s*\{[^}]*color:\s*var\(--ink-muted\);[^}]*opacity:\s*1/s);
    expect(css).toMatch(
      /\.folderDeleteBtn:focus-visible\s*\{[^}]*color:\s*var\(--alert-crimson\);[^}]*border-color:\s*var\(--alert-crimson\)/s,
    );
    expect(css).not.toMatch(/\.cardFooter\s*\{[^}]*opacity:\s*0/s);
    expect(css).toMatch(
      /\.cardActionBtn\s*\{[^}]*border:\s*1px\s+solid\s+var\(--border-hairline\)[^}]*color:\s*var\(--ink-muted\)/s,
    );
    expect(css).toMatch(
      /\.card:hover\s+\.cardActionBtn,\s*\.card:focus-within\s+\.cardActionBtn\s*\{[^}]*border-color:\s*var\(--border-control\)[^}]*color:\s*var\(--ink-primary\)/s,
    );
    expect(css).toMatch(/\.folderItem:has\(>\s*\.folderBtn\)\s*\{[\s\S]*?padding-inline-end:/);
    expect(css).toMatch(/\.content\s*\{[\s\S]*?min-block-size:\s*0;[\s\S]*?overflow-y:\s*auto/);
    expect(css).toMatch(/@media\s*\(forced-colors:\s*active\)[\s\S]*?\.storageFill\s*\{[\s\S]*?forced-color-adjust:\s*none/);

    // Verify every var(--token) used in LibraryView.module.css exists in tokens.css
    const definedTokens = new Set(
      Array.from(tokensCss.matchAll(/(--[a-z0-9-]+)\s*:/gi), (m) => m[1]),
    );
    const usedTokens = Array.from(css.matchAll(/var\((--[a-z0-9-]+)\)/gi), (m) => m[1]);
    for (const token of usedTokens) {
      expect(definedTokens.has(token), `Undefined CSS token ${token}`).toBe(true);
    }
  });
});
