import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CameraCapture } from '../../src/components/CameraCapture';
import { EmptyWorkbench } from '../../src/components/EmptyWorkbench';
import { LiveAnnouncer } from '../../src/components/LiveAnnouncer';
import { TopBar } from '../../src/components/TopBar';

afterEach(() => {
  cleanup();
});

describe('Workbench shell, empty state, camera fallback, and announcer', () => {
  it('renders plain privacy copy and triggers camera or photo upload from EmptyWorkbench', async () => {
    const user = userEvent.setup();
    const onOpenCamera = vi.fn();
    const onFilesSelected = vi.fn();

    render(<EmptyWorkbench onOpenCamera={onOpenCamera} onFilesSelected={onFilesSelected} />);

    expect(screen.getByText(/Processed on your device/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open camera' }));
    expect(onOpenCamera).toHaveBeenCalledTimes(1);

    const fileInput = screen.getByLabelText('Choose photos') as HTMLInputElement;
    const file = new File(['abc'], 'scan.jpg', { type: 'image/jpeg' });
    await user.upload(fileInput, file);
    expect(onFilesSelected).toHaveBeenCalledWith([file]);
  });

  it('supports drag-and-drop file selection on EmptyWorkbench', () => {
    const onFilesSelected = vi.fn();
    render(<EmptyWorkbench onOpenCamera={vi.fn()} onFilesSelected={onFilesSelected} />);

    const dropzone = screen.getByText('Scan a document').closest('div');
    expect(dropzone).not.toBeNull();

    const file = new File(['img'], 'dropped.png', { type: 'image/png' });
    fireEvent.dragOver(dropzone!);
    fireEvent.drop(dropzone!, { dataTransfer: { files: [file] } });

    expect(onFilesSelected).toHaveBeenCalledWith([file]);
  });

  it('shows actionable fallback when camera API is unavailable or permission denied', async () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockRejectedValue(new DOMException('Denied', 'NotAllowedError')),
      },
    });

    const user = userEvent.setup();
    const onFallbackFiles = vi.fn();
    const onClose = vi.fn();

    render(
      <CameraCapture
        onCaptureFile={vi.fn()}
        onFallbackFiles={onFallbackFiles}
        onClose={onClose}
      />,
    );

    expect(await screen.findByText(/Camera access is unavailable/i)).toBeInTheDocument();
    const fallbackInput = screen.getByLabelText('Choose photo') as HTMLInputElement;
    expect(fallbackInput).toHaveAttribute('capture', 'environment');

    const file = new File(['photo'], 'fallback.jpg', { type: 'image/jpeg' });
    await user.upload(fallbackInput, file);
    expect(onFallbackFiles).toHaveBeenCalledWith([file]);

    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('enables Capture page when stream is ready and stops media tracks on unmount', async () => {
    const stopTrack = vi.fn();
    const mockStream = {
      getTracks: () => [{ stop: stopTrack }],
    } as unknown as MediaStream;

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue(mockStream),
      },
    });

    const { unmount } = render(
      <CameraCapture
        onCaptureFile={vi.fn()}
        onFallbackFiles={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const captureButton = screen.getByRole('button', { name: 'Capture page' });
    expect(captureButton).toBeDisabled();

    await vi.waitFor(() => {
      expect(captureButton).toBeEnabled();
    });

    unmount();
    expect(stopTrack).toHaveBeenCalledTimes(1);
  });

  it('exposes TopBar Save PDF action and centralized LiveAnnouncer regions', async () => {
    const user = userEvent.setup();
    const onOpenExport = vi.fn();
    const onDismissAlert = vi.fn();
    render(
      <>
        <TopBar pageCount={2} isProcessing={false} onOpenExport={onOpenExport} onResetSession={vi.fn()} />
        <LiveAnnouncer
          politeMessage="PDF saved"
          alertMessage="Could not open photo.heic."
          onDismissAlert={onDismissAlert}
        />
      </>,
    );

    expect(screen.getByText('2 pages')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save PDF' }));
    expect(onOpenExport).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toHaveTextContent('PDF saved');
    expect(screen.getByRole('alert')).toHaveTextContent('Could not open photo.heic.');

    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismissAlert).toHaveBeenCalledTimes(1);
  });

  it('handles TopBar empty, singular, and processing states and hides null alert', async () => {
    const user = userEvent.setup();
    const onResetSession = vi.fn();

    const { rerender } = render(
      <>
        <TopBar pageCount={0} isProcessing={false} onOpenExport={vi.fn()} onResetSession={onResetSession} />
        <LiveAnnouncer politeMessage="" alertMessage={null} onDismissAlert={vi.fn()} />
      </>,
    );

    expect(screen.queryByRole('button', { name: 'Save PDF' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Clear session' })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    rerender(
      <TopBar pageCount={1} isProcessing={true} onOpenExport={vi.fn()} onResetSession={onResetSession} />,
    );

    expect(screen.getByText('1 page')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Processing page' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save PDF' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Clear session' }));
    expect(onResetSession).toHaveBeenCalledTimes(1);
  });
});
