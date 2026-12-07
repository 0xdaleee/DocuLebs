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
import type { FilterSettings, Quad, Rotation } from '../cv/types';

export type WorkspaceMode = 'crop' | 'enhance';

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
  renderSeq: number;
  status: 'processing' | 'ready' | 'error';
  errorMessage?: string;
}

export interface SessionState {
  pages: PageRecord[];
  activePageId: string | null;
  mode: WorkspaceMode;
  hasUnexportedChanges: boolean;
}

export type SessionAction =
  | { type: 'ADD_PAGE'; page: PageRecord; switchToMode?: WorkspaceMode }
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
    }
  | { type: 'SET_PAGE_STATUS'; pageId: string; status: PageRecord['status']; errorMessage?: string }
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

  track(slotKey: string, url: string): void {
    const existing = this.urls.get(slotKey);
    if (existing && existing !== url) {
      safeRevokeObjectUrl(existing);
    }
    this.urls.set(slotKey, url);
  }

  /** Tracks preview/thumb URLs if renderSeq is current; revokes incoming URLs immediately if stale. */
  trackPageRender(pageId: string, renderSeq: number, previewUrl: string, thumbnailUrl: string): boolean {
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

  revokePage(pageId: string): void {
    this.latestSeq.delete(pageId);
    for (const key of Array.from(this.urls.keys())) {
      if (key.startsWith(`${pageId}:`)) {
        const url = this.urls.get(key);
        if (url) safeRevokeObjectUrl(url);
        this.urls.delete(key);
      }
    }
  }

  revokeAll(): void {
    this.latestSeq.clear();
    for (const url of this.urls.values()) {
      safeRevokeObjectUrl(url);
    }
    this.urls.clear();
  }
}

/** Creates a clean initial session state with no pages or unexported changes. */
export function createInitialSessionState(): SessionState {
  return {
    pages: [],
    activePageId: null,
    mode: 'crop',
    hasUnexportedChanges: false,
  };
}

/** Pure reducer managing non-destructive page records, ordering, mode, and dirty tracking. */
export function sessionReducer(state: SessionState, action: SessionAction): SessionState {
  switch (action.type) {
    case 'ADD_PAGE':
      return {
        ...state,
        pages: [...state.pages, action.page],
        activePageId: action.page.id,
        mode: action.switchToMode ?? 'crop',
        hasUnexportedChanges: true,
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
            renderSeq: action.renderSeq,
            status: 'ready',
            errorMessage: undefined,
          };
        }),
      };
    case 'SET_PAGE_STATUS':
      return {
        ...state,
        pages: state.pages.map((p) =>
          p.id === action.pageId ? { ...p, status: action.status, errorMessage: action.errorMessage } : p,
        ),
      };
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
      if (action.type === 'ADD_PAGE') {
        activePageIdsRef.current.add(action.page.id);
      } else if (action.type === 'REMOVE_PAGE') {
        activePageIdsRef.current.delete(action.pageId);
        urlRegistryRef.current?.revokePage(action.pageId);
      } else if (action.type === 'RESET_SESSION') {
        activePageIdsRef.current.clear();
        urlRegistryRef.current?.revokeAll();
      } else if (action.type === 'SET_RENDERED_PREVIEW') {
        if (!activePageIdsRef.current.has(action.pageId)) {
          safeRevokeObjectUrl(action.previewUrl);
          if (action.thumbnailUrl !== action.previewUrl) {
            safeRevokeObjectUrl(action.thumbnailUrl);
          }
          return;
        }
        const accepted = urlRegistryRef.current?.trackPageRender(
          action.pageId,
          action.renderSeq,
          action.previewUrl,
          action.thumbnailUrl,
        );
        if (accepted === false) return;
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
