import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, createEvent, fireEvent, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CameraCapture } from '../../src/components/CameraCapture';
import { EmptyWorkbench } from '../../src/components/EmptyWorkbench';
import { LiveAnnouncer } from '../../src/components/LiveAnnouncer';
import { TopBar } from '../../src/components/TopBar';
import { useCameraStream } from '../../src/hooks/useCameraStream';
import { useInstallPrompt } from '../../src/hooks/useInstallPrompt';
import { useOnlineStatus } from '../../src/hooks/useOnlineStatus';

const originalMediaDevicesDescriptor = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');

afterEach(() => {
  cleanup();
  if (originalMediaDevicesDescriptor) {
    Object.defineProperty(navigator, 'mediaDevices', originalMediaDevicesDescriptor);
  } else {
    delete (navigator as { mediaDevices?: unknown }).mediaDevices;
  }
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

  it('supports drag-and-drop file selection and ignores dragleave into child elements', () => {
    const onFilesSelected = vi.fn();
    render(<EmptyWorkbench onOpenCamera={vi.fn()} onFilesSelected={onFilesSelected} />);

    const heading = screen.getByText('Scan a document');
    const dropzone = heading.closest('div');
    expect(dropzone).not.toBeNull();

    fireEvent.dragOver(dropzone!);
    expect(dropzone!.className).toMatch(/dropzoneActive/);

    // Moving pointer into a child inside the dropzone must not clear the active state.
    const childLeaveEvent = createEvent.dragLeave(dropzone!);
    Object.defineProperty(childLeaveEvent, 'relatedTarget', { value: heading });
    fireEvent(dropzone!, childLeaveEvent);
    expect(dropzone!.className).toMatch(/dropzoneActive/);

    // Leaving the dropzone altogether must clear the active state.
    const outsideLeaveEvent = createEvent.dragLeave(dropzone!);
    Object.defineProperty(outsideLeaveEvent, 'relatedTarget', { value: document.body });
    fireEvent(dropzone!, outsideLeaveEvent);
    expect(dropzone!.className).not.toMatch(/dropzoneActive/);

    const file = new File(['img'], 'dropped.png', { type: 'image/png' });
    fireEvent.dragOver(dropzone!);
    fireEvent.drop(dropzone!, { dataTransfer: { files: [file] } });

    expect(onFilesSelected).toHaveBeenCalledWith([file]);
  });

  it('exposes focus-visible proxy styling on file-input labels in CSS and adjacent DOM order', async () => {
    const emptyCss = readFileSync(resolve('src/components/EmptyWorkbench.module.css'), 'utf8');
    const cameraCss = readFileSync(resolve('src/components/CameraCapture.module.css'), 'utf8');

    expect(emptyCss).toMatch(/\.fileLabel:has\(\+\s*\.hiddenInput:focus-visible\)\s*\{[\s\S]*?outline:\s*var\(--focus-ring\)/);
    expect(cameraCss).toMatch(/\.shutter:has\(\+\s*\.hiddenInput:focus-visible\)\s*\{[\s\S]*?outline:\s*var\(--focus-ring\)/);

    render(<EmptyWorkbench onOpenCamera={vi.fn()} onFilesSelected={vi.fn()} />);
    const emptyLabel = screen.getByText('Choose photos');
    const emptyInput = screen.getByLabelText('Choose photos');
    expect(emptyLabel.nextElementSibling).toBe(emptyInput);

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockRejectedValue(new DOMException('Denied', 'NotAllowedError')),
      },
    });
    render(<CameraCapture onCaptureFile={vi.fn()} onFallbackFiles={vi.fn()} onClose={vi.fn()} />);
    const cameraLabel = await screen.findByText('Choose photo');
    const cameraInput = screen.getByLabelText('Choose photo');
    expect(cameraLabel.nextElementSibling).toBe(cameraInput);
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

  it('resets and re-acquires stream cleanly when useCameraStream active prop toggles', async () => {
    const stopTrack1 = vi.fn();
    const stopTrack2 = vi.fn();
    const stream1 = { getTracks: () => [{ stop: stopTrack1 }] } as unknown as MediaStream;
    const stream2 = { getTracks: () => [{ stop: stopTrack2 }] } as unknown as MediaStream;

    let resolveSecond!: (value: MediaStream) => void;
    const secondPromise = new Promise<MediaStream>((resolve) => {
      resolveSecond = resolve;
    });

    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(stream1)
      .mockReturnValueOnce(secondPromise);

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });

    const { result, rerender, unmount } = renderHook(
      ({ active }: { active: boolean }) => useCameraStream(active),
      { initialProps: { active: true } },
    );

    expect(result.current.status).toBe('loading');
    await vi.waitFor(() => {
      expect(result.current.status).toBe('ready');
    });
    expect(result.current.stream).toBe(stream1);

    rerender({ active: false });
    expect(stopTrack1).toHaveBeenCalledTimes(1);
    expect(result.current).toEqual({
      stream: null,
      status: 'unavailable',
      errorMessage: null,
    });

    rerender({ active: true });
    expect(result.current).toEqual({
      stream: null,
      status: 'loading',
      errorMessage: null,
    });

    resolveSecond(stream2);
    await vi.waitFor(() => {
      expect(result.current.status).toBe('ready');
    });
    expect(result.current.stream).toBe(stream2);

    unmount();
    expect(stopTrack2).toHaveBeenCalledTimes(1);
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
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('PDF saved');
    expect(status).not.toHaveClass('visually-hidden');
    expect(status).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent('Could not open photo.heic.');

    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismissAlert).toHaveBeenCalledTimes(1);

    const announcerSrc = readFileSync(resolve('src/components/LiveAnnouncer.tsx'), 'utf8');
    expect(announcerSrc).not.toContain('style=');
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

  it('supports TopBar v2 library/workbench modes, editable title, save status, offline pill, install button, and valid CSS tokens', async () => {
    const user = userEvent.setup();
    const onNewScan = vi.fn();
    const onBackToLibrary = vi.fn();
    const onRenameTitle = vi.fn();
    const onInstall = vi.fn();
    const onExportClick = vi.fn();
    const onClearSession = vi.fn();

    const { rerender } = render(
      <TopBar
        view="library"
        isOffline={true}
        canInstall={true}
        onInstall={onInstall}
        onNewScan={onNewScan}
      />,
    );

    expect(screen.getByRole('heading', { level: 1, name: 'DocuLens' })).toBeInTheDocument();
    expect(screen.getByText('Offline — saving locally')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '← Library' })).toBeNull();
    expect(screen.queryByLabelText('Document title')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Install app' }));
    expect(onInstall).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'New scan' }));
    expect(onNewScan).toHaveBeenCalledTimes(1);

    rerender(
      <TopBar
        view="workbench"
        pageCount={2}
        showLibraryBack={true}
        onBackToLibrary={onBackToLibrary}
        documentTitle="Tax Form"
        onRenameTitle={onRenameTitle}
        saveStatus="saving"
        exportDisabled={false}
        onExportClick={onExportClick}
        onClearSession={onClearSession}
      />,
    );

    expect(screen.queryByText('Offline — saving locally')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Install app' })).toBeNull();
    expect(screen.getByText('Saving...')).toBeInTheDocument();
    const titleInput = screen.getByLabelText('Document title') as HTMLInputElement;
    expect(titleInput.value).toBe('Tax Form');
    await user.type(titleInput, 's');
    expect(onRenameTitle).toHaveBeenCalledWith('Tax Forms');

    await user.click(screen.getByRole('button', { name: '← Library' }));
    expect(onBackToLibrary).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Save PDF' }));
    expect(onExportClick).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Clear session' }));
    expect(onClearSession).toHaveBeenCalledTimes(1);

    rerender(
      <TopBar
        view="workbench"
        pageCount={2}
        showLibraryBack={true}
        onBackToLibrary={onBackToLibrary}
        documentTitle="Tax Form"
        onRenameTitle={onRenameTitle}
        saveStatus="saved"
      />,
    );
    expect(screen.getByText('Saved locally')).toBeInTheDocument();

    // Verify TopBar.module.css uses only defined CSS tokens from tokens.css
    const topBarCss = readFileSync(resolve('src/components/TopBar.module.css'), 'utf8');
    const tokensCss = readFileSync(resolve('src/styles/tokens.css'), 'utf8');
    const definedTokens = new Set(
      Array.from(tokensCss.matchAll(/(--[a-z0-9-]+)\s*:/gi), (m) => m[1]),
    );
    for (const m of topBarCss.matchAll(/var\((--[a-z0-9-]+)\)/gi)) {
      expect(definedTokens.has(m[1]), `Undefined TopBar token ${m[1]}`).toBe(true);
    }
  });

  it('tracks online/offline state in useOnlineStatus and beforeinstallprompt in useInstallPrompt', async () => {
    const origOnLine = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine');
    try {
      Object.defineProperty(Navigator.prototype, 'onLine', {
        configurable: true,
        get: () => true,
      });
      const { result: onlineRes } = renderHook(() => useOnlineStatus());
      expect(onlineRes.current).toBe(true);

      Object.defineProperty(Navigator.prototype, 'onLine', {
        configurable: true,
        get: () => false,
      });
      fireEvent(window, new Event('offline'));
      expect(onlineRes.current).toBe(false);

      Object.defineProperty(Navigator.prototype, 'onLine', {
        configurable: true,
        get: () => true,
      });
      fireEvent(window, new Event('online'));
      expect(onlineRes.current).toBe(true);

      const { result: installRes } = renderHook(() => useInstallPrompt());
      expect(installRes.current.canInstall).toBe(false);

      const prompt = vi.fn().mockResolvedValue(undefined);
      const evt = new Event('beforeinstallprompt', { cancelable: true }) as Event & {
        prompt: () => Promise<void>;
        userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
      };
      evt.prompt = prompt;
      evt.userChoice = Promise.resolve({ outcome: 'dismissed' });
      fireEvent(window, evt);
      expect(evt.defaultPrevented).toBe(true);
      expect(installRes.current.canInstall).toBe(true);

      await installRes.current.promptInstall();
      expect(prompt).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => {
        expect(installRes.current.canInstall).toBe(false);
      });

      // Clears deferred event cleanly even when prompt() rejects
      const rejectEvt = new Event('beforeinstallprompt', { cancelable: true }) as Event & {
        prompt: () => Promise<void>;
        userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
      };
      rejectEvt.prompt = vi.fn().mockRejectedValue(new Error('Install cancelled'));
      rejectEvt.userChoice = Promise.resolve({ outcome: 'dismissed' });
      fireEvent(window, rejectEvt);
      expect(installRes.current.canInstall).toBe(true);
      await expect(installRes.current.promptInstall()).rejects.toThrow('Install cancelled');
      await vi.waitFor(() => {
        expect(installRes.current.canInstall).toBe(false);
      });
    } finally {
      if (origOnLine) Object.defineProperty(Navigator.prototype, 'onLine', origOnLine);
    }
  });
});
