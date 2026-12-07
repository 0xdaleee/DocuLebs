import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type Dispatch,
  type ReactNode,
} from 'react';
import type { FilterPreset, FilterSettings, Quad, Rotation } from '../cv/types';

export type WorkspaceMode = 'crop' | 'enhance';
export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

export interface PageRecord {
  id: string;
  sourceBlob: Blob;
  sourceWidth: number;
  sourceHeight: number;
  previewSourceBlob: Blob;
  quad: Quad;
  rotation: Rotation;
  filter: FilterSettings;
  renderedPreviewUrl: string | null;
  thumbnailUrl: string | null;
  renderedOriginalUrl?: string | null;
  filterThumbUrls?: Partial<Record<FilterPreset, string>>;
  thumbBlob?: Blob | null;
  renderedPreviewBlob?: Blob | null;
  renderSeq: number;
  status: 'processing' | 'ready' | 'error';
  errorMessage?: string;
}

export interface SessionState {
  pages: PageRecord[];
  activePageId: string | null;
  mode: WorkspaceMode;
  hasUnexportedChanges: boolean;
  documentId: string | null;
  documentTitle: string;
  folderId: string | null;
  saveStatus: SaveStatus;
}

export type SessionAction =
  | {
      type: 'ADD_PAGE';
      page: PageRecord;
      switchToMode?: WorkspaceMode;
      documentId?: string;
      documentTitle?: string;
    }
  | { type: 'SELECT_PAGE'; pageId: string }
  | { type: 'SET_MODE'; mode: WorkspaceMode }
  | { type: 'UPDATE_QUAD'; pageId: string; quad: Quad }
  | { type: 'UPDATE_FILTER'; pageId: string; filter: FilterSettings }
  | { type: 'ROTATE_PAGE'; pageId: string; delta: 90 | -90 }
  | { type: 'REORDER_PAGE'; fromIndex: number; toIndex: number }
  | { type: 'REMOVE_PAGE'; pageId: string }
  | {
      type: 'SET_RENDERED_PREVIEW';
      pageId: string;
      previewUrl: string;
      thumbnailUrl: string;
      renderSeq: number;
      renderedPreviewBlob?: Blob | null;
      thumbBlob?: Blob | null;
    }
  | { type: 'SET_ORIGINAL_PREVIEW'; pageId: string; originalUrl: string | null }
  | {
      type: 'SET_FILTER_THUMBS';
      pageId: string;
      filterThumbUrls: Partial<Record<FilterPreset, string>>;
    }
  | { type: 'SET_PAGE_STATUS'; pageId: string; status: PageRecord['status']; errorMessage?: string }
  | {
      type: 'LOAD_DOCUMENT';
      documentId: string;
      documentTitle: string;
      folderId: string | null;
      pages: PageRecord[];
      mode?: WorkspaceMode;
      activePageId?: string | null;
    }
  | {
      type: 'SET_DOCUMENT_META';
      documentId?: string | null;
      documentTitle?: string;
      folderId?: string | null;
    }
  | { type: 'SET_SAVE_STATUS'; saveStatus: SaveStatus }
  | { type: 'MARK_EXPORTED' }
  | { type: 'RESET_SESSION' };

/** Tracks active ObjectURLs per page slot and revokes stale, replaced, or removed URLs. */
function safeRevokeObjectUrl(url: string): void {
  if (typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(url);
  }
}

export class ObjectUrlRegistry {
  private readonly urls = new Map<string, string>();
  private readonly latestSeq = new Map<string, number>();

  private isReferencedElsewhere(url: string, excludeKey?: string): boolean {
    for (const [k, v] of this.urls) {
      if (k !== excludeKey && v === url) return true;
    }
    return false;
  }

  track(slotKey: string, url: string): void {
    const existing = this.urls.get(slotKey);
    if (existing && existing !== url && !this.isReferencedElsewhere(existing, slotKey)) {
      safeRevokeObjectUrl(existing);
    }
    this.urls.set(slotKey, url);
  }

  revokeSlot(slotKey: string): void {
    const existing = this.urls.get(slotKey);
    if (!existing) return;
    this.urls.delete(slotKey);
    if (!this.isReferencedElsewhere(existing)) {
      safeRevokeObjectUrl(existing);
    }
  }

  /** Tracks preview/thumb URLs if renderSeq is current; revokes incoming URLs immediately if stale. */
  trackPageRender(
    pageId: string,
    renderSeq: number,
    previewUrl: string,
    thumbnailUrl: string,
  ): boolean {
    const currentSeq = this.latestSeq.get(pageId) ?? 0;
    if (renderSeq < currentSeq) {
      safeRevokeObjectUrl(previewUrl);
      if (thumbnailUrl !== previewUrl) safeRevokeObjectUrl(thumbnailUrl);
      return false;
    }
    this.latestSeq.set(pageId, renderSeq);
    this.track(`${pageId}:preview`, previewUrl);
    this.track(`${pageId}:thumb`, thumbnailUrl);
    return true;
  }

  /** Tracks per-page 144px filter preset thumbnail URLs, revoking replaced or omitted slots. */
  trackFilterThumbs(
    pageId: string,
    filterThumbUrls: Partial<Record<FilterPreset, string>>,
  ): void {
    const prefix = `${pageId}:fthumb:`;
    const nextSlots = new Map<string, string>();
    for (const [preset, url] of Object.entries(filterThumbUrls)) {
      if (url) {
        nextSlots.set(`${prefix}${preset}`, url);
      }
    }
    for (const key of Array.from(this.urls.keys())) {
      if (key.startsWith(prefix) && !nextSlots.has(key)) {
        this.revokeSlot(key);
      }
    }
    for (const [slotKey, url] of nextSlots) {
      this.track(slotKey, url);
    }
  }

  revokePage(pageId: string): void {
    this.latestSeq.delete(pageId);
    const toRevoke = new Set<string>();
    for (const key of Array.from(this.urls.keys())) {
      if (key.startsWith(`${pageId}:`)) {
        const url = this.urls.get(key);
        if (url) toRevoke.add(url);
        this.urls.delete(key);
      }
    }
    for (const url of toRevoke) {
      if (!this.isReferencedElsewhere(url)) {
        safeRevokeObjectUrl(url);
      }
    }
  }

  revokeAll(): void {
    this.latestSeq.clear();
    const unique = new Set(this.urls.values());
    this.urls.clear();
    for (const url of unique) {
      safeRevokeObjectUrl(url);
    }
  }
}

/** Creates a clean initial session state with no pages, document metadata, or unexported changes. */
export function createInitialSessionState(): SessionState {
  return {
    pages: [],
    activePageId: null,
    mode: 'crop',
    hasUnexportedChanges: false,
    documentId: null,
    documentTitle: '',
    folderId: null,
    saveStatus: 'idle',
  };
}

function normalizeAddedPage(page: PageRecord): PageRecord {
  return {
    renderedOriginalUrl: null,
    filterThumbUrls: {},
    thumbBlob: null,
    renderedPreviewBlob: null,
    ...page,
  };
}

/** Pure reducer managing non-destructive page records, document metadata, ordering, mode, and dirty tracking. */
export function sessionReducer(state: SessionState, action: SessionAction): SessionState {
  switch (action.type) {
    case 'ADD_PAGE':
      return {
        ...state,
        pages: [...state.pages, normalizeAddedPage(action.page)],
        activePageId: action.page.id,
        mode: action.switchToMode ?? 'crop',
        hasUnexportedChanges: true,
        documentId: state.documentId ?? action.documentId ?? null,
        documentTitle: state.documentTitle || action.documentTitle || '',
      };
    case 'SELECT_PAGE':
      return { ...state, activePageId: action.pageId };
    case 'SET_MODE':
      return { ...state, mode: action.mode };
    case 'UPDATE_QUAD':
      return {
        ...state,
        hasUnexportedChanges: true,
        pages: state.pages.map((p) => (p.id === action.pageId ? { ...p, quad: action.quad } : p)),
      };
    case 'UPDATE_FILTER':
      return {
        ...state,
        hasUnexportedChanges: true,
        pages: state.pages.map((p) => (p.id === action.pageId ? { ...p, filter: action.filter } : p)),
      };
    case 'ROTATE_PAGE':
      return {
        ...state,
        hasUnexportedChanges: true,
        pages: state.pages.map((p) => {
          if (p.id !== action.pageId) return p;
          const next = (((p.rotation + action.delta) % 360) + 360) % 360;
          return { ...p, rotation: next as Rotation };
        }),
      };
    case 'REORDER_PAGE': {
      const { fromIndex, toIndex } = action;
      if (
        fromIndex === toIndex ||
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= state.pages.length ||
        toIndex >= state.pages.length
      ) {
        return state;
      }
      const next = state.pages.slice();
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return { ...state, pages: next, hasUnexportedChanges: true };
    }
    case 'REMOVE_PAGE': {
      const idx = state.pages.findIndex((p) => p.id === action.pageId);
      if (idx === -1) return state;
      const next = state.pages.filter((p) => p.id !== action.pageId);
      let nextActive = state.activePageId;
      if (state.activePageId === action.pageId) {
        nextActive = next[Math.min(idx, next.length - 1)]?.id ?? null;
      }
      return {
        ...state,
        pages: next,
        activePageId: nextActive,
        hasUnexportedChanges: next.length > 0,
      };
    }
    case 'SET_RENDERED_PREVIEW':
      return {
        ...state,
        pages: state.pages.map((p) => {
          if (p.id !== action.pageId) return p;
          if (action.renderSeq < p.renderSeq) return p;
          return {
            ...p,
            renderedPreviewUrl: action.previewUrl,
            thumbnailUrl: action.thumbnailUrl,
            renderedPreviewBlob:
              action.renderedPreviewBlob !== undefined
                ? action.renderedPreviewBlob
                : p.renderedPreviewBlob,
            thumbBlob: action.thumbBlob !== undefined ? action.thumbBlob : p.thumbBlob,
            renderSeq: action.renderSeq,
            status: 'ready',
            errorMessage: undefined,
          };
        }),
      };
    case 'SET_ORIGINAL_PREVIEW':
      return {
        ...state,
        pages: state.pages.map((p) =>
          p.id === action.pageId ? { ...p, renderedOriginalUrl: action.originalUrl } : p,
        ),
      };
    case 'SET_FILTER_THUMBS':
      return {
        ...state,
        pages: state.pages.map((p) =>
          p.id === action.pageId ? { ...p, filterThumbUrls: action.filterThumbUrls } : p,
        ),
      };
    case 'SET_PAGE_STATUS':
      return {
        ...state,
        pages: state.pages.map((p) =>
          p.id === action.pageId
            ? { ...p, status: action.status, errorMessage: action.errorMessage }
            : p,
        ),
      };
    case 'LOAD_DOCUMENT': {
      const normalizedPages = action.pages.map(normalizeAddedPage);
      return {
        pages: normalizedPages,
        activePageId: action.activePageId ?? normalizedPages[0]?.id ?? null,
        mode: action.mode ?? (normalizedPages.length > 0 ? 'enhance' : 'crop'),
        hasUnexportedChanges: false,
        documentId: action.documentId,
        documentTitle: action.documentTitle,
        folderId: action.folderId,
        saveStatus: 'saved',
      };
    }
    case 'SET_DOCUMENT_META':
      return {
        ...state,
        documentId: action.documentId !== undefined ? action.documentId : state.documentId,
        documentTitle:
          action.documentTitle !== undefined ? action.documentTitle : state.documentTitle,
        folderId: action.folderId !== undefined ? action.folderId : state.folderId,
      };
    case 'SET_SAVE_STATUS':
      return { ...state, saveStatus: action.saveStatus };
    case 'MARK_EXPORTED':
      return { ...state, hasUnexportedChanges: false };
    case 'RESET_SESSION':
      return createInitialSessionState();
    default:
      return state;
  }
}

interface SessionContextValue {
  state: SessionState;
  dispatch: Dispatch<SessionAction>;
  urlRegistry: ObjectUrlRegistry;
}

const SessionContext = createContext<SessionContextValue | null>(null);

/** Provides session state, dispatch with integrated ObjectURL lifecycle tracking, and registry. */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, rawDispatch] = useReducer(sessionReducer, undefined, createInitialSessionState);
  const urlRegistryRef = useRef<ObjectUrlRegistry | null>(null);
  if (!urlRegistryRef.current) {
    urlRegistryRef.current = new ObjectUrlRegistry();
  }
  const activePageIdsRef = useRef<Set<string>>(new Set());

  const dispatch: Dispatch<SessionAction> = useMemo(() => {
    return (action) => {
      const registry = urlRegistryRef.current;
      if (action.type === 'ADD_PAGE') {
        activePageIdsRef.current.add(action.page.id);
        if (action.page.renderedPreviewUrl && action.page.thumbnailUrl) {
          registry?.trackPageRender(
            action.page.id,
            action.page.renderSeq,
            action.page.renderedPreviewUrl,
            action.page.thumbnailUrl,
          );
        }
        if (action.page.renderedOriginalUrl) {
          registry?.track(`${action.page.id}:original`, action.page.renderedOriginalUrl);
        }
        if (action.page.filterThumbUrls) {
          registry?.trackFilterThumbs(action.page.id, action.page.filterThumbUrls);
        }
      } else if (action.type === 'REMOVE_PAGE') {
        activePageIdsRef.current.delete(action.pageId);
        registry?.revokePage(action.pageId);
      } else if (action.type === 'RESET_SESSION') {
        activePageIdsRef.current.clear();
        registry?.revokeAll();
      } else if (action.type === 'LOAD_DOCUMENT') {
        activePageIdsRef.current.clear();
        registry?.revokeAll();
        for (const p of action.pages) {
          activePageIdsRef.current.add(p.id);
          if (p.renderedPreviewUrl) {
            registry?.track(`${p.id}:preview`, p.renderedPreviewUrl);
          }
          if (p.thumbnailUrl) {
            registry?.track(`${p.id}:thumb`, p.thumbnailUrl);
          }
          if (p.renderedOriginalUrl) {
            registry?.track(`${p.id}:original`, p.renderedOriginalUrl);
          }
          if (p.filterThumbUrls) {
            registry?.trackFilterThumbs(p.id, p.filterThumbUrls);
          }
        }
      } else if (action.type === 'SET_RENDERED_PREVIEW') {
        if (!activePageIdsRef.current.has(action.pageId)) {
          safeRevokeObjectUrl(action.previewUrl);
          if (action.thumbnailUrl !== action.previewUrl) {
            safeRevokeObjectUrl(action.thumbnailUrl);
          }
          return;
        }
        const accepted = registry?.trackPageRender(
          action.pageId,
          action.renderSeq,
          action.previewUrl,
          action.thumbnailUrl,
        );
        if (accepted === false) return;
      } else if (action.type === 'SET_ORIGINAL_PREVIEW') {
        if (!activePageIdsRef.current.has(action.pageId)) {
          if (action.originalUrl) safeRevokeObjectUrl(action.originalUrl);
          return;
        }
        if (action.originalUrl) {
          registry?.track(`${action.pageId}:original`, action.originalUrl);
        } else {
          registry?.revokeSlot(`${action.pageId}:original`);
        }
      } else if (action.type === 'SET_FILTER_THUMBS') {
        if (!activePageIdsRef.current.has(action.pageId)) {
          for (const url of Object.values(action.filterThumbUrls)) {
            if (url) safeRevokeObjectUrl(url);
          }
          return;
        }
        registry?.trackFilterThumbs(action.pageId, action.filterThumbUrls);
      }
      rawDispatch(action);
    };
  }, []);

  useEffect(() => {
    const registry = urlRegistryRef.current;
    return () => {
      registry?.revokeAll();
    };
  }, []);

  const value = useMemo(
    () => ({ state, dispatch, urlRegistry: urlRegistryRef.current! }),
    [state, dispatch],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

/** Accesses the active DocuLens session store; must be called inside SessionProvider. */
export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession must be used inside SessionProvider');
  return ctx;
}
