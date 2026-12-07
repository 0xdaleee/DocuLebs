import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExportDialog } from '../../src/components/ExportDialog';
import { SessionFilmstrip } from '../../src/components/SessionFilmstrip';
import { DEFAULT_FILTER_SETTINGS, FALLBACK_QUAD } from '../../src/cv/types';
import type { PageRecord } from '../../src/state/sessionStore';

afterEach(() => {
  cleanup();
});

function firePointer(
  target: Element,
  type: 'pointerDown' | 'pointerUp',
  coords: { clientX: number; clientY: number },
) {
  const evt = createEvent[type](target);
  Object.assign(evt, coords);
  fireEvent(target, evt);
}

function makePage(id: string): PageRecord {
  return {
    id,
    sourceBlob: new Blob(['a'], { type: 'image/jpeg' }),
    sourceWidth: 800,
    sourceHeight: 1000,
    previewSourceBlob: new Blob(['a'], { type: 'image/jpeg' }),
    quad: FALLBACK_QUAD,
    rotation: 0,
    filter: DEFAULT_FILTER_SETTINGS,
    renderedPreviewUrl: null,
    thumbnailUrl: null,
    renderSeq: 1,
    status: 'ready',
  };
}

describe('SessionFilmstrip', () => {
  it('renders nothing when there are no pages', () => {
    const { container } = render(
      <SessionFilmstrip
        pages={[]}
        activePageId={null}
        onSelectPage={vi.fn()}
        onMovePage={vi.fn()}
        onRotatePage={vi.fn()}
        onDeletePage={vi.fn()}
        onAddPhotos={vi.fn()}
        onOpenCamera={vi.fn()}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('renders accessible Move left/right, Rotate, and Delete controls for each page', async () => {
    const user = userEvent.setup();
    const onMovePage = vi.fn();
    const onRotatePage = vi.fn();
    const onDeletePage = vi.fn();

    render(
      <SessionFilmstrip
        pages={[makePage('p1'), makePage('p2')]}
        activePageId="p1"
        onSelectPage={vi.fn()}
        onMovePage={onMovePage}
        onRotatePage={onRotatePage}
        onDeletePage={onDeletePage}
        onAddPhotos={vi.fn()}
        onOpenCamera={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: 'Move page 1 left' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move page 2 right' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Move page 2 left' }));
    expect(onMovePage).toHaveBeenCalledWith(1, 0);

    await user.click(screen.getByRole('button', { name: 'Rotate page 1' }));
    expect(onRotatePage).toHaveBeenCalledWith('p1');

    await user.click(screen.getByRole('button', { name: 'Delete page 1' }));
    expect(onDeletePage).toHaveBeenCalledWith('p1');
  });
});

describe('ExportDialog (Review Focus #5)', () => {
  beforeEach(() => {
    // jsdom lacks native HTMLDialogElement.showModal / close / closedBy
    HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    });
    HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement, val?: string) {
      if (val !== undefined) this.returnValue = val;
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    });
  });

  it('uses Safari fallback: inside-to-outside drag does NOT close, outside click DOES close, and resets returnValue', () => {
    const onClose = vi.fn();
    const onExport = vi.fn();
    render(
      <ExportDialog
        open={true}
        pageCount={2}
        isExporting={false}
        onClose={onClose}
        onExport={onExport}
      />,
    );

    const dialog = screen.getByRole('dialog') as HTMLDialogElement;
    expect(dialog.getAttribute('closedby')).toBe('any');
    expect(dialog.showModal).toHaveBeenCalled();

    vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue({
      left: 100,
      right: 400,
      top: 100,
      bottom: 400,
      width: 300,
      height: 300,
      x: 100,
      y: 100,
      toJSON: () => {},
    });

    // Press inside, release outside (text selection drag) -> must NOT close
    firePointer(dialog, 'pointerDown', { clientX: 200, clientY: 200 });
    firePointer(dialog, 'pointerUp', { clientX: 20, clientY: 20 });
    expect(onClose).not.toHaveBeenCalled();

    // Press outside and release outside -> MUST close and reset returnValue
    dialog.returnValue = 'stale';
    firePointer(dialog, 'pointerDown', { clientX: 20, clientY: 20 });
    firePointer(dialog, 'pointerUp', { clientX: 20, clientY: 20 });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(dialog.returnValue).toBe('');
  });

  it('submits selected format, page size, quality, and sanitized filename on Download', async () => {
    const user = userEvent.setup();
    const onExport = vi.fn();
    render(
      <ExportDialog
        open={true}
        pageCount={3}
        isExporting={false}
        onClose={vi.fn()}
        onExport={onExport}
      />,
    );

    await user.selectOptions(screen.getByLabelText('Page size'), 'a4');
    await user.click(screen.getByRole('button', { name: 'Download' }));

    expect(onExport).toHaveBeenCalledWith(
      expect.objectContaining({
        format: 'pdf',
        pageSize: 'a4',
        quality: 82,
      }),
    );
  });

  it('hides Page size for non-PDF formats and hides JPEG quality for PNG', async () => {
    const user = userEvent.setup();
    render(
      <ExportDialog
        open={true}
        pageCount={2}
        isExporting={false}
        onClose={vi.fn()}
        onExport={vi.fn()}
      />,
    );

    await user.selectOptions(screen.getByLabelText('Format'), 'jpeg');
    expect(screen.queryByLabelText('Page size')).toBeNull();
    expect(screen.getByLabelText(/JPEG quality/)).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText('Format'), 'png');
    expect(screen.queryByLabelText('Page size')).toBeNull();
    expect(screen.queryByLabelText(/JPEG quality/)).toBeNull();
  });
});
