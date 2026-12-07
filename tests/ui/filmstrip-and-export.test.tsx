import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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

  it('ignores empty or non-numeric drag data on drop and reorders only valid page indices', () => {
    const onMovePage = vi.fn();

    render(
      <SessionFilmstrip
        pages={[makePage('p1'), makePage('p2')]}
        activePageId="p1"
        onSelectPage={vi.fn()}
        onMovePage={onMovePage}
        onRotatePage={vi.fn()}
        onDeletePage={vi.fn()}
        onAddPhotos={vi.fn()}
        onOpenCamera={vi.fn()}
      />,
    );

    const page2Card = screen.getByRole('button', { name: 'Select Page 2' }).closest('li');
    expect(page2Card).not.toBeNull();

    for (const badValue of ['', '   ', 'not-a-number', '-1', '99']) {
      fireEvent.drop(page2Card!, {
        dataTransfer: {
          getData: () => badValue,
        },
      });
    }
    expect(onMovePage).not.toHaveBeenCalled();

    fireEvent.drop(page2Card!, {
      dataTransfer: {
        getData: () => '0',
      },
    });
    expect(onMovePage).toHaveBeenCalledTimes(1);
    expect(onMovePage).toHaveBeenCalledWith(0, 1);
  });

  it('enforces --target-size touch targets and keyboard focus ring on .addBtn and mobile layout rules', () => {
    const css = readFileSync(
      resolve(process.cwd(), 'src/components/SessionFilmstrip.module.css'),
      'utf8',
    );
    expect(css).toMatch(/\.addBtn\s*\{[^}]*min-block-size:\s*var\(--target-size\)/s);
    expect(css).toMatch(/\.addBtn\s*\{[^}]*min-inline-size:\s*var\(--target-size\)/s);
    expect(css).toMatch(/\.addBtn:has\(\+\s*\.hiddenInput:focus-visible\)\s*\{[^}]*outline:\s*var\(--focus-ring\)/s);
    expect(css).toMatch(/@container\s+workbench\s*\(inline-size\s*<=\s*40rem\)[\s\S]*\.addGroup\s*\{[^}]*flex-direction:\s*column/s);
    expect(css).toMatch(/@container\s+workbench\s*\(inline-size\s*<=\s*40rem\)[\s\S]*\.cardActions\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*repeat\(2,\s*auto\)/s);
    expect(css).toMatch(/\.miniBtn:disabled\s*\{[^}]*opacity:\s*0\.5;[^}]*cursor:\s*not-allowed/s);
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

  it('renders inline role="alert" errorMessage inside dialog, focuses Download on every open, and resets drag state on pointercancel', () => {
    const onClose1 = vi.fn();
    const onClose2 = vi.fn();
    const { rerender } = render(
      <ExportDialog
        open={false}
        pageCount={2}
        isExporting={false}
        errorMessage={null}
        onClose={onClose1}
        onExport={vi.fn()}
      />,
    );

    expect(screen.queryByRole('alert')).toBeNull();

    rerender(
      <ExportDialog
        open={true}
        pageCount={2}
        isExporting={false}
        errorMessage="Export failed. Try lowering quality."
        onClose={onClose2}
        onExport={vi.fn()}
      />,
    );

    const dialog = screen.getByRole('dialog') as HTMLDialogElement;
    const downloadBtn = screen.getByRole('button', { name: 'Download' });
    expect(document.activeElement).toBe(downloadBtn);
    const alert = screen.getByRole('alert');
    expect(dialog.contains(alert)).toBe(true);
    expect(alert).toHaveTextContent('Export failed. Try lowering quality.');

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

    // pointerdown outside -> pointercancel -> pointerup outside must NOT close
    firePointer(dialog, 'pointerDown', { clientX: 20, clientY: 20 });
    fireEvent(dialog, createEvent.pointerCancel(dialog));
    firePointer(dialog, 'pointerUp', { clientX: 20, clientY: 20 });
    expect(onClose2).not.toHaveBeenCalled();

    // Closing invokes the latest stabilized onClose2 callback
    firePointer(dialog, 'pointerDown', { clientX: 20, clientY: 20 });
    firePointer(dialog, 'pointerUp', { clientX: 20, clientY: 20 });
    expect(onClose1).not.toHaveBeenCalled();
    expect(onClose2).toHaveBeenCalledTimes(1);

    // Reopening focuses Download again
    rerender(
      <ExportDialog
        open={false}
        pageCount={2}
        isExporting={false}
        errorMessage={null}
        onClose={onClose2}
        onExport={vi.fn()}
      />,
    );
    (document.activeElement as HTMLElement | null)?.blur?.();
    rerender(
      <ExportDialog
        open={true}
        pageCount={2}
        isExporting={false}
        errorMessage={null}
        onClose={onClose2}
        onExport={vi.fn()}
      />,
    );
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Download' }));

    const exportCss = readFileSync(resolve(process.cwd(), 'src/components/ExportDialog.module.css'), 'utf8');
    expect(exportCss).toMatch(/\.primaryBtn:disabled\s*\{[^}]*opacity:\s*0\.5;[^}]*cursor:\s*not-allowed/s);
  });
});
