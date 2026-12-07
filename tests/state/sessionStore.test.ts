import { act, render, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_FILTER_SETTINGS, FALLBACK_QUAD } from '../../src/cv/types';
import { useUnsavedGuard } from '../../src/hooks/useUnsavedGuard';
import {
  createInitialSessionState,
  ObjectUrlRegistry,
  SessionProvider,
  sessionReducer,
  useSession,
  type PageRecord,
} from '../../src/state/sessionStore';

function makePage(id: string): PageRecord {
  return {
    id,
    sourceBlob: new Blob(['src'], { type: 'image/jpeg' }),
    sourceWidth: 1000,
    sourceHeight: 1400,
    previewSourceBlob: new Blob(['prev'], { type: 'image/jpeg' }),
    quad: FALLBACK_QUAD,
    rotation: 0,
    filter: DEFAULT_FILTER_SETTINGS,
    renderedPreviewUrl: null,
    thumbnailUrl: null,
    renderSeq: 0,
    status: 'ready',
  };
}

function spyRevokeObjectUrl() {
  const original = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
  const spy = vi.fn();
  Object.defineProperty(URL, 'revokeObjectURL', {
    value: spy,
    configurable: true,
    writable: true,
  });
  return {
    spy,
    restore: () => {
      if (original) Object.defineProperty(URL, 'revokeObjectURL', original);
      else delete (URL as unknown as Record<string, unknown>).revokeObjectURL;
    },
  };
}

describe('sessionReducer & ObjectUrlRegistry', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    vi.restoreAllMocks();
  });

  it('supports non-destructive add, reorder, rotate, and delete with dirty tracking', () => {
    let state = createInitialSessionState();
    state = sessionReducer(state, { type: 'ADD_PAGE', page: makePage('p1') });
    state = sessionReducer(state, { type: 'ADD_PAGE', page: makePage('p2') });
    expect(state.pages.map((p) => p.id)).toEqual(['p1', 'p2']);
    expect(state.activePageId).toBe('p2');
    expect(state.hasUnexportedChanges).toBe(true);

    state = sessionReducer(state, { type: 'REORDER_PAGE', fromIndex: 1, toIndex: 0 });
    expect(state.pages.map((p) => p.id)).toEqual(['p2', 'p1']);

    state = sessionReducer(state, { type: 'ROTATE_PAGE', pageId: 'p2', delta: 90 });
    expect(state.pages[0].rotation).toBe(90);

    state = sessionReducer(state, { type: 'MARK_EXPORTED' });
    expect(state.hasUnexportedChanges).toBe(false);

    state = sessionReducer(state, { type: 'REMOVE_PAGE', pageId: 'p2' });
    expect(state.pages.map((p) => p.id)).toEqual(['p1']);
    expect(state.activePageId).toBe('p1');
  });

  it('ignores stale renderSeq updates and revokes replaced or removed ObjectURLs (Review Focus #3)', () => {
    const { spy: revokeSpy, restore } = spyRevokeObjectUrl();
    cleanups.push(restore);
    const registry = new ObjectUrlRegistry();

    const url1 = 'blob:preview-1';
    const url2 = 'blob:preview-2';
    registry.track('p1:preview', url1);
    registry.track('p1:preview', url2);
    expect(revokeSpy).toHaveBeenCalledWith(url1);

    let state = createInitialSessionState();
    state = sessionReducer(state, { type: 'ADD_PAGE', page: makePage('p1') });
    state = sessionReducer(state, {
      type: 'SET_RENDERED_PREVIEW',
      pageId: 'p1',
      previewUrl: url2,
      thumbnailUrl: 'blob:thumb-2',
      renderSeq: 2,
    });
    // Late stale update with renderSeq 1 must be ignored
    state = sessionReducer(state, {
      type: 'SET_RENDERED_PREVIEW',
      pageId: 'p1',
      previewUrl: url1,
      thumbnailUrl: 'blob:thumb-1',
      renderSeq: 1,
    });
    expect(state.pages[0].renderedPreviewUrl).toBe(url2);
    expect(state.pages[0].renderSeq).toBe(2);

    registry.revokePage('p1');
    expect(revokeSpy).toHaveBeenCalledWith(url2);
  });

  it('revokes stale incoming URLs immediately in trackPageRender and revokes all on revokeAll', () => {
    const { spy: revokeSpy, restore } = spyRevokeObjectUrl();
    cleanups.push(restore);
    const registry = new ObjectUrlRegistry();

    expect(registry.trackPageRender('p1', 2, 'blob:p2', 'blob:t2')).toBe(true);
    expect(registry.trackPageRender('p1', 1, 'blob:stale-p1', 'blob:stale-t1')).toBe(false);

    expect(revokeSpy).toHaveBeenCalledWith('blob:stale-p1');
    expect(revokeSpy).toHaveBeenCalledWith('blob:stale-t1');

    registry.revokeAll();
    expect(revokeSpy).toHaveBeenCalledWith('blob:p2');
    expect(revokeSpy).toHaveBeenCalledWith('blob:t2');
  });

  it('SessionProvider integrates ObjectUrlRegistry lifecycle with dispatch and unmount', () => {
    const { spy: revokeSpy, restore } = spyRevokeObjectUrl();
    cleanups.push(restore);
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(SessionProvider, null, children);

    const { result, unmount } = renderHook(() => useSession(), { wrapper });

    act(() => {
      result.current.dispatch({ type: 'ADD_PAGE', page: makePage('p1') });
      result.current.dispatch({
        type: 'SET_RENDERED_PREVIEW',
        pageId: 'p1',
        previewUrl: 'blob:p1-v2',
        thumbnailUrl: 'blob:t1-v2',
        renderSeq: 2,
      });
      result.current.dispatch({
        type: 'SET_RENDERED_PREVIEW',
        pageId: 'p1',
        previewUrl: 'blob:p1-v1',
        thumbnailUrl: 'blob:t1-v1',
        renderSeq: 1,
      });
    });

    expect(result.current.state.pages[0].renderedPreviewUrl).toBe('blob:p1-v2');
    expect(revokeSpy).toHaveBeenCalledWith('blob:p1-v1');
    expect(revokeSpy).toHaveBeenCalledWith('blob:t1-v1');

    act(() => {
      result.current.dispatch({ type: 'REMOVE_PAGE', pageId: 'p1' });
    });
    expect(revokeSpy).toHaveBeenCalledWith('blob:p1-v2');
    expect(revokeSpy).toHaveBeenCalledWith('blob:t1-v2');

    unmount();
  });

  it('immediately revokes late SET_RENDERED_PREVIEW URLs arriving after REMOVE_PAGE or RESET_SESSION', () => {
    const { spy: revokeSpy, restore } = spyRevokeObjectUrl();
    cleanups.push(restore);
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(SessionProvider, null, children);

    const { result } = renderHook(() => useSession(), { wrapper });

    act(() => {
      result.current.dispatch({ type: 'ADD_PAGE', page: makePage('p1') });
      result.current.dispatch({ type: 'ADD_PAGE', page: makePage('p2') });
      result.current.dispatch({ type: 'REMOVE_PAGE', pageId: 'p1' });
    });
    revokeSpy.mockClear();

    // Late render arrives for removed page p1 -> must be revoked immediately and ignored
    act(() => {
      result.current.dispatch({
        type: 'SET_RENDERED_PREVIEW',
        pageId: 'p1',
        previewUrl: 'blob:late-p1-preview',
        thumbnailUrl: 'blob:late-p1-thumb',
        renderSeq: 99,
      });
    });

    expect(revokeSpy).toHaveBeenCalledWith('blob:late-p1-preview');
    expect(revokeSpy).toHaveBeenCalledWith('blob:late-p1-thumb');
    expect(result.current.state.pages.map((p) => p.id)).toEqual(['p2']);

    // Same URL for preview and thumb should only revoke once, and RESET_SESSION invalidates p2
    act(() => {
      result.current.dispatch({ type: 'RESET_SESSION' });
    });
    revokeSpy.mockClear();

    act(() => {
      result.current.dispatch({
        type: 'SET_RENDERED_PREVIEW',
        pageId: 'p2',
        previewUrl: 'blob:late-p2-shared',
        thumbnailUrl: 'blob:late-p2-shared',
        renderSeq: 100,
      });
    });

    expect(revokeSpy).toHaveBeenCalledTimes(1);
    expect(revokeSpy).toHaveBeenCalledWith('blob:late-p2-shared');
  });

  it('throws when useSession is called outside SessionProvider', () => {
    expect(() => renderHook(() => useSession())).toThrow(
      'useSession must be used inside SessionProvider',
    );
  });

  it('handles LOAD_DOCUMENT, SET_DOCUMENT_META, SET_SAVE_STATUS, and revokes :source/:original/:fthumb:* URLs cleanly', () => {
    const { spy: revokeSpy, restore } = spyRevokeObjectUrl();
    cleanups.push(restore);
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(SessionProvider, null, children);

    const { result, unmount } = renderHook(() => useSession(), { wrapper });

    act(() => {
      result.current.dispatch({
        type: 'LOAD_DOCUMENT',
        documentId: 'doc-1',
        documentTitle: 'Scan 1',
        folderId: 'folder-a',
        pages: [
          {
            ...makePage('p1'),
            renderedPreviewUrl: 'blob:p1-prev',
            thumbnailUrl: 'blob:p1-thumb',
            renderedOriginalUrl: 'blob:p1-orig',
            filterThumbUrls: {
              enhance: 'blob:p1-ft-enh',
              bw: 'blob:p1-ft-bw',
            },
          },
        ],
      });
    });

    expect(result.current.state.documentId).toBe('doc-1');
    expect(result.current.state.documentTitle).toBe('Scan 1');
    expect(result.current.state.folderId).toBe('folder-a');
    expect(result.current.state.mode).toBe('enhance');
    expect(result.current.state.saveStatus).toBe('saved');

    act(() => {
      result.current.urlRegistry.track('p1:source', 'blob:p1-src');
      result.current.dispatch({
        type: 'SET_DOCUMENT_META',
        documentTitle: 'Renamed Scan',
      });
      result.current.dispatch({
        type: 'SET_SAVE_STATUS',
        saveStatus: 'saving',
      });
      result.current.dispatch({
        type: 'SET_ORIGINAL_PREVIEW',
        pageId: 'p1',
        originalUrl: 'blob:p1-orig-2',
      });
      result.current.dispatch({
        type: 'SET_FILTER_THUMBS',
        pageId: 'p1',
        filterThumbUrls: { enhance: 'blob:p1-ft-enh-2' },
      });
    });

    expect(result.current.state.documentTitle).toBe('Renamed Scan');
    expect(result.current.state.saveStatus).toBe('saving');
    expect(revokeSpy).toHaveBeenCalledWith('blob:p1-orig');
    expect(revokeSpy).toHaveBeenCalledWith('blob:p1-ft-enh');
    expect(revokeSpy).toHaveBeenCalledWith('blob:p1-ft-bw');

    revokeSpy.mockClear();
    act(() => {
      result.current.dispatch({ type: 'REMOVE_PAGE', pageId: 'p1' });
    });

    expect(revokeSpy).toHaveBeenCalledWith('blob:p1-src');
    expect(revokeSpy).toHaveBeenCalledWith('blob:p1-prev');
    expect(revokeSpy).toHaveBeenCalledWith('blob:p1-thumb');
    expect(revokeSpy).toHaveBeenCalledWith('blob:p1-orig-2');
    expect(revokeSpy).toHaveBeenCalledWith('blob:p1-ft-enh-2');

    // Late SET_ORIGINAL_PREVIEW and SET_FILTER_THUMBS for removed page must immediately revoke
    revokeSpy.mockClear();
    act(() => {
      result.current.dispatch({
        type: 'SET_ORIGINAL_PREVIEW',
        pageId: 'p1',
        originalUrl: 'blob:late-orig',
      });
      result.current.dispatch({
        type: 'SET_FILTER_THUMBS',
        pageId: 'p1',
        filterThumbUrls: { enhance: 'blob:late-ft' },
      });
    });
    expect(revokeSpy).toHaveBeenCalledWith('blob:late-orig');
    expect(revokeSpy).toHaveBeenCalledWith('blob:late-ft');

    unmount();
  });
});

describe('useUnsavedGuard', () => {
  it('registers beforeunload handler only when enabled', () => {
    function GuardTest({ enabled }: { enabled: boolean }) {
      useUnsavedGuard(enabled);
      return null;
    }

    const { rerender, unmount } = render(createElement(GuardTest, { enabled: false }));
    const disabledEvent = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(disabledEvent);
    expect(disabledEvent.defaultPrevented).toBe(false);

    rerender(createElement(GuardTest, { enabled: true }));
    const enabledEvent = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(enabledEvent);
    expect(enabledEvent.defaultPrevented).toBe(true);

    unmount();
    const afterUnmountEvent = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(afterUnmountEvent);
    expect(afterUnmountEvent.defaultPrevented).toBe(false);
  });
});
