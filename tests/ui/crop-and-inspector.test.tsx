import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CropStage,
  projectToRotatedSpace,
  unprojectFromRotatedSpace,
} from '../../src/components/CropStage';
import { InspectorRail } from '../../src/components/InspectorRail';
import { DEFAULT_FILTER_SETTINGS, FALLBACK_QUAD, type Quad } from '../../src/cv/types';

afterEach(() => {
  cleanup();
});

describe('CropStage rotation coordinate projection & keyboard corner nudging', () => {
  it('inverts normalized point projection cleanly across all 4 rotations', () => {
    const pt = { x: 0.25, y: 0.7 };
    for (const rot of [0, 90, 180, 270] as const) {
      const forward = projectToRotatedSpace(pt, rot);
      const back = unprojectFromRotatedSpace(forward, rot);
      expect(back.x).toBeCloseTo(pt.x, 6);
      expect(back.y).toBeCloseTo(pt.y, 6);
    }
  });

  it('nudges top-left corner via Arrow keys (1% step, 0.2% with Shift)', () => {
    const onQuadChange = vi.fn();
    render(
      <CropStage
        sourceBlob={new Blob(['x'], { type: 'image/jpeg' })}
        quad={FALLBACK_QUAD}
        rotation={0}
        mode="crop"
        previewUrl={null}
        onQuadChange={onQuadChange}
        onAutoDetect={vi.fn()}
        onRotate={vi.fn()}
        onApplyCrop={vi.fn()}
        onEditCrop={vi.fn()}
      />,
    );

    const tlHandle = screen.getByRole('button', { name: 'Top-left corner' });
    expect(tlHandle).toHaveAccessibleDescription(/Use arrow keys to move corner/i);

    fireEvent.keyDown(tlHandle, { key: 'ArrowRight' });
    const nextQuad = onQuadChange.mock.calls[0][0] as Quad;
    expect(nextQuad[0].x).toBeCloseTo(0.09, 4);

    fireEvent.keyDown(tlHandle, { key: 'ArrowDown', shiftKey: true });
    const fineQuad = onQuadChange.mock.calls[1][0] as Quad;
    expect(fineQuad[0].y).toBeCloseTo(0.082, 4);
  });

  it('projects keyboard nudging back to source space when rotated 90 degrees', () => {
    const onQuadChange = vi.fn();
    render(
      <CropStage
        sourceBlob={new Blob(['x'], { type: 'image/jpeg' })}
        quad={FALLBACK_QUAD}
        rotation={90}
        mode="crop"
        previewUrl={null}
        onQuadChange={onQuadChange}
        onAutoDetect={vi.fn()}
        onRotate={vi.fn()}
        onApplyCrop={vi.fn()}
        onEditCrop={vi.fn()}
      />,
    );

    const tlHandle = screen.getByRole('button', { name: 'Top-left corner' });
    // At 90deg, rotated x = 1 - source.y. Moving ArrowRight increases rotated x by 0.01, so source.y decreases by 0.01.
    fireEvent.keyDown(tlHandle, { key: 'ArrowRight' });
    const nextQuad = onQuadChange.mock.calls[0][0] as Quad;
    expect(nextQuad[0].x).toBeCloseTo(0.08, 4);
    expect(nextQuad[0].y).toBeCloseTo(0.07, 4);
  });

  it('shows the magnifier loupe during corner pointer drag and hides it on pointer up', () => {
    const onQuadChange = vi.fn();
    const drawImageSpy = vi.fn();
    const strokeSpy = vi.fn();
    const getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue({
        clearRect: vi.fn(),
        drawImage: drawImageSpy,
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        stroke: strokeSpy,
        save: vi.fn(),
        restore: vi.fn(),
        translate: vi.fn(),
        rotate: vi.fn(),
      } as unknown as CanvasRenderingContext2D);

    try {
      const { container } = render(
        <CropStage
          sourceBlob={new Blob(['x'], { type: 'image/jpeg' })}
          quad={FALLBACK_QUAD}
          rotation={0}
          mode="crop"
          previewUrl={null}
          onQuadChange={onQuadChange}
          onAutoDetect={vi.fn()}
          onRotate={vi.fn()}
          onApplyCrop={vi.fn()}
          onEditCrop={vi.fn()}
        />,
      );

      const canvas = screen.getByLabelText('Document crop canvas') as HTMLCanvasElement;
      const frame = canvas.parentElement!;
      vi.spyOn(frame, 'getBoundingClientRect').mockReturnValue({
        left: 0,
        top: 0,
        width: 200,
        height: 200,
        right: 200,
        bottom: 200,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      const brHandle = screen.getByRole('button', { name: 'Bottom-right corner' });
      expect(container.querySelectorAll('canvas')).toHaveLength(1);

      fireEvent.pointerDown(brHandle, { pointerId: 1 });
      const canvases = container.querySelectorAll('canvas');
      expect(canvases).toHaveLength(2);
      // Verify 2.5x zoom sample span (112 / 2.5 = 44.8) and crosshair stroke when source canvas has dimensions
      expect(drawImageSpy).toHaveBeenCalledWith(
        canvas,
        expect.any(Number),
        expect.any(Number),
        112 / 2.5,
        112 / 2.5,
        0,
        0,
        112,
        112,
      );
      expect(strokeSpy).toHaveBeenCalled();

      const moveEvent = createEvent.pointerMove(brHandle);
      Object.assign(moveEvent, { pointerId: 1, clientX: 160, clientY: 150 });
      fireEvent(brHandle, moveEvent);

      expect(onQuadChange).toHaveBeenCalledTimes(1);
      const draggedQuad = onQuadChange.mock.calls[0][0] as Quad;
      expect(draggedQuad[2].x).toBeCloseTo(0.8, 4);
      expect(draggedQuad[2].y).toBeCloseTo(0.75, 4);

      fireEvent.pointerUp(brHandle, { pointerId: 1 });
      expect(container.querySelectorAll('canvas')).toHaveLength(1);
    } finally {
      getContextSpy.mockRestore();
    }
  });

  it('renders error and retry action in enhance mode when status is error', async () => {
    const user = userEvent.setup();
    const onRetryProcessing = vi.fn();
    render(
      <CropStage
        sourceBlob={new Blob(['x'], { type: 'image/jpeg' })}
        quad={FALLBACK_QUAD}
        rotation={0}
        mode="enhance"
        previewUrl={null}
        status="error"
        errorMessage="Worker crashed"
        onQuadChange={vi.fn()}
        onAutoDetect={vi.fn()}
        onRotate={vi.fn()}
        onApplyCrop={vi.fn()}
        onEditCrop={vi.fn()}
        onRetryProcessing={onRetryProcessing}
      />,
    );

    expect(screen.getByText('Worker crashed')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry processing' }));
    expect(onRetryProcessing).toHaveBeenCalledTimes(1);
  });
});

describe('InspectorRail', () => {
  it('switches filter presets via accessible radio group and updates contrast and brightness sliders', async () => {
    const user = userEvent.setup();
    const onFilterChange = vi.fn();
    render(
      <InspectorRail
        mode="enhance"
        filter={DEFAULT_FILTER_SETTINGS}
        onFilterChange={onFilterChange}
        onEditCrop={vi.fn()}
        onApplyCrop={vi.fn()}
        onRotate={vi.fn()}
        onAutoDetect={vi.fn()}
        onFullFrame={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('radio', { name: 'B&W' }));
    expect(onFilterChange).toHaveBeenCalledWith({
      preset: 'bw',
      brightness: 0,
      contrast: 0,
    });

    const contrastSlider = screen.getByLabelText(/Contrast/i);
    fireEvent.change(contrastSlider, { target: { value: '15' } });
    expect(onFilterChange).toHaveBeenLastCalledWith({
      preset: 'magic',
      brightness: 0,
      contrast: 15,
    });

    const brightnessSlider = screen.getByLabelText(/Brightness/i);
    fireEvent.change(brightnessSlider, { target: { value: '-10' } });
    expect(onFilterChange).toHaveBeenLastCalledWith({
      preset: 'magic',
      brightness: -10,
      contrast: 0,
    });
  });

  it('renders mode-specific action buttons in crop and enhance modes', async () => {
    const user = userEvent.setup();
    const onAutoDetect = vi.fn();
    const onFullFrame = vi.fn();
    const onApplyCrop = vi.fn();
    const onEditCrop = vi.fn();
    const onRotate = vi.fn();

    const { rerender } = render(
      <InspectorRail
        mode="crop"
        filter={DEFAULT_FILTER_SETTINGS}
        onFilterChange={vi.fn()}
        onEditCrop={onEditCrop}
        onApplyCrop={onApplyCrop}
        onRotate={onRotate}
        onAutoDetect={onAutoDetect}
        onFullFrame={onFullFrame}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Auto-detect' }));
    await user.click(screen.getByRole('button', { name: 'Full image' }));
    await user.click(screen.getByRole('button', { name: 'Apply crop' }));
    expect(onAutoDetect).toHaveBeenCalledTimes(1);
    expect(onFullFrame).toHaveBeenCalledTimes(1);
    expect(onApplyCrop).toHaveBeenCalledTimes(1);

    rerender(
      <InspectorRail
        mode="enhance"
        filter={DEFAULT_FILTER_SETTINGS}
        onFilterChange={vi.fn()}
        onEditCrop={onEditCrop}
        onApplyCrop={onApplyCrop}
        onRotate={onRotate}
        onAutoDetect={onAutoDetect}
        onFullFrame={onFullFrame}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Edit crop' }));
    await user.click(screen.getByRole('button', { name: 'Rotate 90°' }));
    expect(onEditCrop).toHaveBeenCalledTimes(1);
    expect(onRotate).toHaveBeenCalledTimes(1);
  });
});
