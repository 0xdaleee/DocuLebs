import { StrictMode } from 'react';
import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmDialog } from '../../src/components/ConfirmDialog';
import { InputDialog } from '../../src/components/InputDialog';

function firePointer(
  target: Element,
  type: 'pointerDown' | 'pointerUp',
  coords: { clientX: number; clientY: number },
) {
  const evt = createEvent[type](target);
  Object.assign(evt, coords);
  fireEvent(target, evt);
}

function mockDialogBounds(dialog: HTMLDialogElement) {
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
}

describe('ConfirmDialog & InputDialog (Review Focus #5)', () => {
  const origShowModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
  const origClose = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close');
  const origClosedBy = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'closedBy');

  beforeEach(() => {
    HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    });
    HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement, val?: string) {
      if (val !== undefined) this.returnValue = val;
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    });
  });

  afterEach(() => {
    cleanup();
    if (origShowModal) {
      Object.defineProperty(HTMLDialogElement.prototype, 'showModal', origShowModal);
    }
    if (origClose) {
      Object.defineProperty(HTMLDialogElement.prototype, 'close', origClose);
    }
    if (origClosedBy) {
      Object.defineProperty(HTMLDialogElement.prototype, 'closedBy', origClosedBy);
    } else {
      delete (HTMLDialogElement.prototype as unknown as Record<string, unknown>).closedBy;
    }
  });

  it('ConfirmDialog uses closedby="closerequest" and focuses safe Cancel button on open and reopen', async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    const { rerender } = render(
      <ConfirmDialog
        open={true}
        title="Delete Calc HW4?"
        message="This removes all 3 pages from this device."
        confirmLabel="Delete"
        destructive={true}
        onCancel={onCancel}
        onConfirm={onConfirm}
      />,
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('closedby')).toBe('closerequest');
    expect(dialog).toHaveAccessibleName('Delete Calc HW4?');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));

    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();

    // Programmatic close after confirm must NOT spuriously call onCancel
    rerender(
      <ConfirmDialog
        open={false}
        title="Delete Calc HW4?"
        message="This removes all 3 pages from this device."
        confirmLabel="Delete"
        destructive={true}
        onCancel={onCancel}
        onConfirm={onConfirm}
      />,
    );
    expect(onCancel).not.toHaveBeenCalled();

    // Reopening focuses safe Cancel button again
    (document.activeElement as HTMLElement | null)?.blur?.();
    rerender(
      <ConfirmDialog
        open={true}
        title="Delete Calc HW4?"
        message="This removes all 3 pages from this device."
        confirmLabel="Delete"
        destructive={false}
        onCancel={onCancel}
        onConfirm={onConfirm}
      />,
    );
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
  });

  it('ConfirmDialog invokes onCancel and resets returnValue on user Cancel or native Escape close', async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();

    render(
      <ConfirmDialog
        open={true}
        title="Discard changes?"
        message="Unsaved edits will be lost."
        confirmLabel="Discard"
        destructive={true}
        onCancel={onCancel}
        onConfirm={vi.fn()}
      />,
    );

    const dialog = screen.getByRole('dialog') as HTMLDialogElement;
    dialog.returnValue = 'stale';
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(dialog.returnValue).toBe('');

    // Simulate reopening and native Escape closing the dialog
    dialog.showModal();
    dialog.returnValue = 'escape-val';
    dialog.removeAttribute('open');
    dialog.dispatchEvent(new Event('close'));
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(dialog.returnValue).toBe('');
  });

  it('InputDialog submits trimmed text, links inline validation error via aria-describedby on input and select, and supports folder selection', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    const { rerender } = render(
      <InputDialog
        open={true}
        mode="text"
        title="New folder"
        label="Folder name"
        initialValue=""
        submitLabel="Create folder"
        errorMessage="A folder with this name already exists."
        onClose={vi.fn()}
        onSubmit={onSubmit}
      />,
    );

    const input = screen.getByLabelText('Folder name');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('A folder with this name already exists.');

    await user.type(input, '  Physics  ');
    await user.click(screen.getByRole('button', { name: 'Create folder' }));
    expect(onSubmit).toHaveBeenCalledWith('Physics');

    rerender(
      <InputDialog
        open={true}
        mode="folder-select"
        title="Move document"
        label="Folder"
        initialFolderId={null}
        folders={[{ id: 'f1', name: 'Calculus', createdAt: 1 }]}
        submitLabel="Move"
        errorMessage="Destination folder unavailable."
        onClose={vi.fn()}
        onSubmit={onSubmit}
      />,
    );

    const select = screen.getByLabelText('Folder');
    expect(select).toHaveAttribute('aria-invalid', 'true');
    expect(select).toHaveAccessibleDescription('Destination folder unavailable.');

    await user.selectOptions(select, 'f1');
    fireEvent.submit(screen.getByRole('button', { name: 'Move' }).closest('form')!);
    expect(onSubmit).toHaveBeenLastCalledWith('f1');

    // Clearing errorMessage removes aria-invalid and aria-describedby
    rerender(
      <InputDialog
        open={true}
        mode="folder-select"
        title="Move document"
        label="Folder"
        initialFolderId={null}
        folders={[{ id: 'f1', name: 'Calculus', createdAt: 1 }]}
        submitLabel="Move"
        errorMessage={null}
        onClose={vi.fn()}
        onSubmit={onSubmit}
      />,
    );
    expect(screen.getByLabelText('Folder')).not.toHaveAttribute('aria-invalid');
    expect(screen.getByLabelText('Folder')).not.toHaveAttribute('aria-describedby');
  });

  it('InputDialog uses closedby="any", Safari backdrop light-dismiss fallback, resets returnValue, and avoids spurious onClose on programmatic close', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    const { rerender } = render(
      <InputDialog
        open={true}
        mode="text"
        title="Rename document"
        label="Document title"
        initialValue="Scan 1"
        submitLabel="Save"
        onClose={onClose}
        onSubmit={vi.fn()}
      />,
    );

    const dialog = screen.getByRole('dialog') as HTMLDialogElement;
    expect(dialog.getAttribute('closedby')).toBe('any');
    expect(dialog).toHaveAccessibleName('Rename document');
    mockDialogBounds(dialog);

    // Inside-to-outside drag must NOT close
    firePointer(dialog, 'pointerDown', { clientX: 200, clientY: 200 });
    firePointer(dialog, 'pointerUp', { clientX: 20, clientY: 20 });
    expect(onClose).not.toHaveBeenCalled();

    // Outside pointerdown -> pointercancel -> outside pointerup must NOT close
    firePointer(dialog, 'pointerDown', { clientX: 20, clientY: 20 });
    fireEvent(dialog, createEvent.pointerCancel(dialog));
    firePointer(dialog, 'pointerUp', { clientX: 20, clientY: 20 });
    expect(onClose).not.toHaveBeenCalled();

    // Outside click DOES close and resets returnValue
    dialog.returnValue = 'stale';
    firePointer(dialog, 'pointerDown', { clientX: 20, clientY: 20 });
    firePointer(dialog, 'pointerUp', { clientX: 20, clientY: 20 });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(dialog.returnValue).toBe('');

    // Reopen and close via header Close button
    rerender(
      <InputDialog
        open={false}
        mode="text"
        title="Rename document"
        label="Document title"
        initialValue="Scan 1"
        submitLabel="Save"
        onClose={onClose}
        onSubmit={vi.fn()}
      />,
    );
    rerender(
      <InputDialog
        open={true}
        mode="text"
        title="Rename document"
        label="Document title"
        initialValue="Scan 1"
        submitLabel="Save"
        onClose={onClose}
        onSubmit={vi.fn()}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(2);

    // Reopen and close programmatically via open={false} -> must NOT call onClose
    rerender(
      <InputDialog
        open={false}
        mode="text"
        title="Rename document"
        label="Document title"
        initialValue="Scan 1"
        submitLabel="Save"
        onClose={onClose}
        onSubmit={vi.fn()}
      />,
    );
    rerender(
      <InputDialog
        open={true}
        mode="text"
        title="Rename document"
        label="Document title"
        initialValue="Scan 1"
        submitLabel="Save"
        onClose={onClose}
        onSubmit={vi.fn()}
      />,
    );
    rerender(
      <InputDialog
        open={false}
        mode="text"
        title="Rename document"
        label="Document title"
        initialValue="Scan 1"
        submitLabel="Save"
        onClose={onClose}
        onSubmit={vi.fn()}
      />,
    );
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('works cleanly under React 19 StrictMode for both ConfirmDialog and InputDialog', async () => {
    const user = userEvent.setup();
    const onConfirmCancel = vi.fn();
    const onInputClose = vi.fn();

    const { rerender } = render(
      <StrictMode>
        <ConfirmDialog
          open={true}
          title="Delete folder?"
          message="Documents inside will be moved to Unfiled."
          confirmLabel="Delete"
          destructive={true}
          onCancel={onConfirmCancel}
          onConfirm={vi.fn()}
        />
      </StrictMode>,
    );

    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
    rerender(
      <StrictMode>
        <ConfirmDialog
          open={false}
          title="Delete folder?"
          message="Documents inside will be moved to Unfiled."
          confirmLabel="Delete"
          destructive={true}
          onCancel={onConfirmCancel}
          onConfirm={vi.fn()}
        />
      </StrictMode>,
    );
    expect(onConfirmCancel).not.toHaveBeenCalled();

    cleanup();

    render(
      <StrictMode>
        <InputDialog
          open={true}
          mode="text"
          title="New folder"
          label="Folder name"
          initialValue=""
          submitLabel="Create"
          onClose={onInputClose}
          onSubmit={vi.fn()}
        />
      </StrictMode>,
    );

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onInputClose).toHaveBeenCalledTimes(1);
  });

  it('ignores deferred programmatic close events across rapid open true->false->true, focuses initial InputDialog field, and skips Safari fallback when closedBy exists', () => {
    const deferredDispatches: Array<() => void> = [];
    HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement, val?: string) {
      if (val !== undefined) this.returnValue = val;
      this.removeAttribute('open');
      deferredDispatches.push(() => this.dispatchEvent(new Event('close')));
    });

    const onConfirmCancel = vi.fn();
    const { rerender: rerenderConfirm } = render(
      <ConfirmDialog
        open={true}
        title="Delete doc?"
        message="Permanent."
        confirmLabel="Delete"
        destructive={true}
        onCancel={onConfirmCancel}
        onConfirm={vi.fn()}
      />,
    );
    const confirmDialog = screen.getByRole('dialog') as HTMLDialogElement;

    // Rapid open: true -> false -> true before deferred 'close' arrives
    rerenderConfirm(
      <ConfirmDialog
        open={false}
        title="Delete doc?"
        message="Permanent."
        confirmLabel="Delete"
        destructive={true}
        onCancel={onConfirmCancel}
        onConfirm={vi.fn()}
      />,
    );
    rerenderConfirm(
      <ConfirmDialog
        open={true}
        title="Delete doc?"
        message="Permanent."
        confirmLabel="Delete"
        destructive={true}
        onCancel={onConfirmCancel}
        onConfirm={vi.fn()}
      />,
    );

    expect(deferredDispatches).toHaveLength(1);
    deferredDispatches.shift()!();
    expect(onConfirmCancel).not.toHaveBeenCalled();
    expect(confirmDialog.returnValue).toBe('');

    // Subsequent user Escape still triggers onCancel
    confirmDialog.removeAttribute('open');
    confirmDialog.dispatchEvent(new Event('close'));
    expect(onConfirmCancel).toHaveBeenCalledTimes(1);

    cleanup();

    // Enable native closedBy support -> Safari pointer fallback must be skipped
    Object.defineProperty(HTMLDialogElement.prototype, 'closedBy', {
      configurable: true,
      writable: true,
      value: 'any',
    });

    const onInputClose = vi.fn();
    const { rerender: rerenderInput } = render(
      <InputDialog
        open={true}
        mode="text"
        title="Rename"
        label="Title"
        initialValue="A"
        submitLabel="Save"
        onClose={onInputClose}
        onSubmit={vi.fn()}
      />,
    );
    const inputDialog = screen.getByRole('dialog') as HTMLDialogElement;
    expect(document.activeElement).toBe(screen.getByLabelText('Title'));
    mockDialogBounds(inputDialog);

    // Outside pointer click should NOT invoke Safari fallback close when closedBy exists
    firePointer(inputDialog, 'pointerDown', { clientX: 20, clientY: 20 });
    firePointer(inputDialog, 'pointerUp', { clientX: 20, clientY: 20 });
    expect(deferredDispatches).toHaveLength(0);
    expect(onInputClose).not.toHaveBeenCalled();

    // Rapid open: true -> false -> true with deferred 'close' on InputDialog
    rerenderInput(
      <InputDialog
        open={false}
        mode="folder-select"
        title="Move"
        label="Folder"
        folders={[{ id: 'f1', name: 'Notes', createdAt: 1 }]}
        submitLabel="Move"
        onClose={onInputClose}
        onSubmit={vi.fn()}
      />,
    );
    rerenderInput(
      <InputDialog
        open={true}
        mode="folder-select"
        title="Move"
        label="Folder"
        folders={[{ id: 'f1', name: 'Notes', createdAt: 1 }]}
        submitLabel="Move"
        onClose={onInputClose}
        onSubmit={vi.fn()}
      />,
    );

    // Folder-select focuses <select> on open
    expect(document.activeElement).toBe(screen.getByLabelText('Folder'));
    expect(deferredDispatches).toHaveLength(1);
    deferredDispatches.shift()!();
    expect(onInputClose).not.toHaveBeenCalled();
    expect(inputDialog.returnValue).toBe('');
  });
});
