import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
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

  it('nudges top-left corner via Arrow keys (1% step, 0.2% with Shift) and ignores Alt/Ctrl/Meta chords', () => {
    const onQuadChange = vi.fn();
    render(
      <CropStage
        sourceBlob={new Blob(['x'], { type: 'image/jpeg' })}
        quad={FALLBACK_QUAD}
        rotation={0}
        mode="crop"
        previewUrl={null}
        onQuadChange={onQuadChange}
      />,
    );

    // QuickBar must not be rendered inside CropStage
    expect(screen.queryByRole('button', { name: 'Auto-detect' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Rotate 90°' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Apply crop' })).toBeNull();

    const tlHandle = screen.getByRole('button', { name: 'Top-left corner' });
    expect(tlHandle).toHaveAccessibleDescription(/Use arrow keys to move corner/i);

    fireEvent.keyDown(tlHandle, { key: 'ArrowRight' });
    const nextQuad = onQuadChange.mock.calls[0][0] as Quad;
    expect(nextQuad[0].x).toBeCloseTo(0.09, 4);

    fireEvent.keyDown(tlHandle, { key: 'ArrowDown', shiftKey: true });
    const fineQuad = onQuadChange.mock.calls[1][0] as Quad;
    expect(fineQuad[0].y).toBeCloseTo(0.082, 4);

    // Alt+ArrowLeft, Ctrl+ArrowRight, Meta+ArrowUp must not hijack browser navigation chords
    const altEvent = createEvent.keyDown(tlHandle, { key: 'ArrowLeft', altKey: true });
    fireEvent(tlHandle, altEvent);
    expect(altEvent.defaultPrevented).toBe(false);

    fireEvent.keyDown(tlHandle, { key: 'ArrowRight', ctrlKey: true });
    fireEvent.keyDown(tlHandle, { key: 'ArrowUp', metaKey: true });
    expect(onQuadChange).toHaveBeenCalledTimes(2);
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
      />,
    );

    const tlHandle = screen.getByRole('button', { name: 'Top-left corner' });
    // At 90deg, rotated x = 1 - source.y. Moving ArrowRight increases rotated x by 0.01, so source.y decreases by 0.01.
    fireEvent.keyDown(tlHandle, { key: 'ArrowRight' });
    const nextQuad = onQuadChange.mock.calls[0][0] as Quad;
    expect(nextQuad[0].x).toBeCloseTo(0.08, 4);
    expect(nextQuad[0].y).toBeCloseTo(0.07, 4);
  });

  it('shows the magnifier loupe during corner pointer drag, flips/clamps near edges, uses --reg-cobalt, and hides on pointerup/lostpointercapture/mode or blob change', () => {
    const onQuadChange = vi.fn();
    const drawImageSpy = vi.fn();
    const fillRectSpy = vi.fn();
    const strokeSpy = vi.fn();
    const mockCtx = {
      clearRect: vi.fn(),
      fillRect: fillRectSpy,
      drawImage: drawImageSpy,
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: strokeSpy,
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      strokeStyle: '',
      fillStyle: '',
    } as unknown as CanvasRenderingContext2D;
    const getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(mockCtx);
    document.documentElement.style.setProperty('--reg-cobalt', '#4D9BFF');
    document.documentElement.style.setProperty('--surface-elevated', '#2A3341');

    try {
      const blobA = new Blob(['a'], { type: 'image/jpeg' });
      const blobB = new Blob(['b'], { type: 'image/jpeg' });
      const { container, rerender } = render(
        <CropStage
          sourceBlob={blobA}
          quad={FALLBACK_QUAD}
          rotation={0}
          mode="crop"
          previewUrl={null}
          onQuadChange={onQuadChange}
        />,
      );

      const canvas = screen.getByLabelText('Document crop canvas') as HTMLCanvasElement;
      canvas.width = 400;
      canvas.height = 400;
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
      const loupeEl = canvases[1].parentElement!;
      // (0.92, 0.92): x > 0.85 shifts left (-100%), y >= 0.30 stays above (-130%)
      expect(loupeEl.style.transform).toBe('translate(-100%, -130%)');
      expect(fillRectSpy).toHaveBeenCalledWith(0, 0, 112, 112);
      expect(mockCtx.strokeStyle).toBe('#4D9BFF');
      // Verify 2.5x zoom sample span (112 / 2.5 = 44.8) and crosshair stroke
      expect(drawImageSpy).toHaveBeenCalledWith(
        canvas,
        expect.any(Number),
        expect.any(Number),
        expect.closeTo(112 / 2.5, 3),
        expect.closeTo(112 / 2.5, 3),
        0,
        0,
        expect.closeTo(112, 3),
        expect.closeTo(112, 3),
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

      // Drag top-left corner at (0, 0): flips below (+30%) and shifts right (0%), and clamps drawImage source rect >= 0
      drawImageSpy.mockClear();
      const edgeQuad: Quad = [
        { x: 0, y: 0 },
        { x: 0.9, y: 0.1 },
        { x: 0.9, y: 0.9 },
        { x: 0.1, y: 0.9 },
      ];
      rerender(
        <CropStage
          sourceBlob={blobA}
          quad={edgeQuad}
          rotation={0}
          mode="crop"
          previewUrl={null}
          onQuadChange={onQuadChange}
        />,
      );
      const tlHandle = screen.getByRole('button', { name: 'Top-left corner' });
      fireEvent.pointerDown(tlHandle, { pointerId: 2 });
      const topLoupe = container.querySelectorAll('canvas')[1].parentElement!;
      expect(topLoupe.style.transform).toBe('translate(0%, 30%)');
      // At (0,0), rawSx = -22.4, rawSy = -22.4 -> clamped sx=0, sy=0, sw=22.4, sh=22.4, dx=56, dy=56, dw=56, dh=56
      expect(drawImageSpy).toHaveBeenCalledWith(
        canvas,
        0,
        0,
        expect.closeTo(22.4, 3),
        expect.closeTo(22.4, 3),
        expect.closeTo(56, 3),
        expect.closeTo(56, 3),
        expect.closeTo(56, 3),
        expect.closeTo(56, 3),
      );

      // lostpointercapture clears activeCorner and hides loupe
      fireEvent(tlHandle, new Event('lostpointercapture', { bubbles: true }));
      expect(container.querySelectorAll('canvas')).toHaveLength(1);

      // Changing sourceBlob while active clears activeCorner
      fireEvent.pointerDown(tlHandle, { pointerId: 3 });
      expect(container.querySelectorAll('canvas')).toHaveLength(2);
      rerender(
        <CropStage
          sourceBlob={blobB}
          quad={edgeQuad}
          rotation={0}
          mode="crop"
          previewUrl={null}
          onQuadChange={onQuadChange}
        />,
      );
      expect(container.querySelectorAll('canvas')).toHaveLength(1);

      // Switching away from crop mode and back clears activeCorner
      fireEvent.pointerDown(screen.getByRole('button', { name: 'Top-left corner' }), { pointerId: 4 });
      expect(container.querySelectorAll('canvas')).toHaveLength(2);
      rerender(
        <CropStage
          sourceBlob={blobB}
          quad={edgeQuad}
          rotation={0}
          mode="enhance"
          previewUrl="blob:preview"
          onQuadChange={onQuadChange}
        />,
      );
      rerender(
        <CropStage
          sourceBlob={blobB}
          quad={edgeQuad}
          rotation={0}
          mode="crop"
          previewUrl="blob:preview"
          onQuadChange={onQuadChange}
        />,
      );
      expect(container.querySelectorAll('canvas')).toHaveLength(1);
    } finally {
      document.documentElement.style.removeProperty('--reg-cobalt');
      document.documentElement.style.removeProperty('--surface-elevated');
      getContextSpy.mockRestore();
    }
  });

  it('enforces container-type: size stageBounds, 100cqi/100cqb .frame sizing, and --doc-aspect alignment', () => {
    const css = readFileSync(resolve('src/components/CropStage.module.css'), 'utf8');
    expect(css).toMatch(/\.stage\s*\{[^}]*grid-template-rows:\s*minmax\(0,\s*1fr\)[^}]*padding:\s*1\.5rem/s);
    expect(css).toMatch(
      /\.stageBounds\s*\{[^}]*inline-size:\s*100%;[^}]*block-size:\s*100%;[^}]*min-inline-size:\s*0;[^}]*min-block-size:\s*0;[^}]*container-type:\s*size;/s,
    );
    expect(css).toMatch(
      /\.frame\s*\{[^}]*inline-size:\s*min\(100cqi,\s*calc\(100cqb\s*\*\s*var\(--doc-aspect,\s*1\)\)\);[^}]*block-size:\s*min\(100cqb,\s*calc\(100cqi\s*\/\s*var\(--doc-aspect,\s*1\)\)\);/s,
    );
    expect(css).toMatch(/\.canvas\s*\{[^}]*inline-size:\s*100%;[^}]*block-size:\s*100%;/s);
    expect(css).toMatch(/\.previewImg\s*\{[^}]*max-inline-size:\s*100%;[^}]*max-block-size:\s*100%;[^}]*inline-size:\s*auto;[^}]*block-size:\s*auto/s);
    expect(css).not.toContain('100dvh - 14rem');
    expect(css).not.toContain('.quickBar');

    const origCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    const origRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
    const origImage = globalThis.Image;
    let lastImage: { onload: (() => void) | null; naturalWidth: number; naturalHeight: number } | null = null;
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(() => 'blob:stage-doc'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });
    globalThis.Image = class MockImage {
      onload: (() => void) | null = null;
      naturalWidth = 600;
      naturalHeight = 800;
      src = '';
      constructor() {
        lastImage = this;
      }
    } as unknown as typeof Image;

    const getCtxSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);

    try {
      const blob = new Blob(['img'], { type: 'image/jpeg' });
      const { rerender } = render(
        <CropStage
          sourceBlob={blob}
          quad={FALLBACK_QUAD}
          rotation={0}
          mode="crop"
          previewUrl={null}
          onQuadChange={vi.fn()}
        />,
      );

      const frame = screen.getByLabelText('Document crop canvas').parentElement!;
      expect(frame.style.getPropertyValue('--doc-aspect')).toBe('1');

      // Trigger load for 600x800 image at rotation=0 -> 0.75
      act(() => {
        lastImage!.onload?.();
      });
      expect(frame.style.getPropertyValue('--doc-aspect')).toBe('0.75');

      // Rotate to 90 deg -> drawW=800, drawH=600 -> 800/600
      rerender(
        <CropStage
          sourceBlob={blob}
          quad={FALLBACK_QUAD}
          rotation={90}
          mode="crop"
          previewUrl={null}
          onQuadChange={vi.fn()}
        />,
      );
      act(() => {
        lastImage!.onload?.();
      });
      expect(Number(frame.style.getPropertyValue('--doc-aspect'))).toBeCloseTo(800 / 600, 6);
    } finally {
      getCtxSpy.mockRestore();
      globalThis.Image = origImage;
      if (origCreate) Object.defineProperty(URL, 'createObjectURL', origCreate);
      else delete (URL as unknown as Record<string, unknown>).createObjectURL;
      if (origRevoke) Object.defineProperty(URL, 'revokeObjectURL', origRevoke);
      else delete (URL as unknown as Record<string, unknown>).revokeObjectURL;
    }
  });

  it('renders error and retry action in enhance mode when status is error and has no quickBar buttons', async () => {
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
        onRetryProcessing={onRetryProcessing}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Edit crop' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Rotate 90°' })).toBeNull();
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
      preset: 'enhance',
      brightness: 0,
      contrast: 15,
    });

    const brightnessSlider = screen.getByLabelText(/Brightness/i);
    fireEvent.change(brightnessSlider, { target: { value: '-10' } });
    expect(onFilterChange).toHaveBeenLastCalledWith({
      preset: 'enhance',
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
    await user.click(screen.getByRole('button', { name: 'Rotate 90°' }));
    const applyBtn = screen.getByRole('button', { name: 'Apply crop' });
    expect(applyBtn.className).toMatch(/primaryToolBtn/);
    await user.click(applyBtn);
    expect(onAutoDetect).toHaveBeenCalledTimes(1);
    expect(onFullFrame).toHaveBeenCalledTimes(1);
    expect(onRotate).toHaveBeenCalledTimes(1);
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
    expect(onRotate).toHaveBeenCalledTimes(2);
  });

  it('renders all 5 presets in order, live thumbnail <img> elements, and Compare toggle in enhance mode', async () => {
    const user = userEvent.setup();
    const onFilterChange = vi.fn();
    const onToggleCompare = vi.fn();
    const filterThumbs = {
      enhance: 'blob:thumb-enhance',
      lighten: 'blob:thumb-lighten',
      bw: 'blob:thumb-bw',
      grayscale: 'blob:thumb-grayscale',
      original: 'blob:thumb-original',
    };

    const { container, rerender } = render(
      <InspectorRail
        mode="enhance"
        filter={DEFAULT_FILTER_SETTINGS}
        filterThumbs={filterThumbs}
        isComparing={false}
        onToggleCompare={onToggleCompare}
        onFilterChange={onFilterChange}
        onEditCrop={vi.fn()}
        onApplyCrop={vi.fn()}
        onRotate={vi.fn()}
        onAutoDetect={vi.fn()}
        onFullFrame={vi.fn()}
      />,
    );

    const radios = screen.getAllByRole('radio') as HTMLInputElement[];
    expect(radios.map((r) => r.value)).toEqual(['enhance', 'lighten', 'bw', 'grayscale', 'original']);
    expect(radios.map((r) => r.closest('label')?.textContent?.replace('✓', '').trim())).toEqual([
      'Enhance',
      'Lighten',
      'B&W',
      'Grayscale',
      'Original',
    ]);

    const imgs = container.querySelectorAll('label img');
    expect(imgs).toHaveLength(5);
    expect(Array.from(imgs).map((img) => img.getAttribute('src'))).toEqual([
      'blob:thumb-enhance',
      'blob:thumb-lighten',
      'blob:thumb-bw',
      'blob:thumb-grayscale',
      'blob:thumb-original',
    ]);

    await user.click(screen.getByRole('radio', { name: 'Lighten' }));
    expect(onFilterChange).toHaveBeenCalledWith({
      preset: 'lighten',
      brightness: 0,
      contrast: 0,
    });

    const compareBtn = screen.getByRole('button', { name: 'Compare' });
    expect(compareBtn).toHaveAttribute('aria-pressed', 'false');
    await user.click(compareBtn);
    expect(onToggleCompare).toHaveBeenCalledTimes(1);

    rerender(
      <InspectorRail
        mode="enhance"
        filter={DEFAULT_FILTER_SETTINGS}
        filterThumbs={filterThumbs}
        isComparing={true}
        onToggleCompare={onToggleCompare}
        onFilterChange={onFilterChange}
        onEditCrop={vi.fn()}
        onApplyCrop={vi.fn()}
        onRotate={vi.fn()}
        onAutoDetect={vi.fn()}
        onFullFrame={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'Compare' })).toHaveAttribute('aria-pressed', 'true');

    // Compare is only shown in enhance mode
    rerender(
      <InspectorRail
        mode="crop"
        filter={DEFAULT_FILTER_SETTINGS}
        filterThumbs={filterThumbs}
        isComparing={true}
        onToggleCompare={onToggleCompare}
        onFilterChange={onFilterChange}
        onEditCrop={vi.fn()}
        onApplyCrop={vi.fn()}
        onRotate={vi.fn()}
        onAutoDetect={vi.fn()}
        onFullFrame={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Compare' })).toBeNull();
  });

  it('enforces layout-stable choice card CSS, mobile overflow/scrollport padding guards, and defined tokens', () => {
    const css = readFileSync(resolve('src/components/InspectorRail.module.css'), 'utf8');
    const cropCss = readFileSync(resolve('src/components/CropStage.module.css'), 'utf8');
    const appCss = readFileSync(resolve('src/App.module.css'), 'utf8');
    const tokensCss = readFileSync(resolve('src/styles/tokens.css'), 'utf8');

    expect(css).toMatch(/\.aside\s*\{[^}]*min-inline-size:\s*0;[^}]*max-inline-size:\s*100%/s);
    expect(css).toMatch(/\.fieldset\s*\{[^}]*min-inline-size:\s*0;[^}]*max-inline-size:\s*100%/s);
    expect(css).toMatch(/\.radioCard\s*\{[^}]*border:\s*2px\s+solid\s+var\(--border-control\)/s);
    expect(css).toContain('@container workbench (inline-size <= 56rem)');
    expect(css).toMatch(
      /@container\s+workbench\s*\(inline-size\s*<=\s*56rem\)[\s\S]*\.aside\s*\{[^}]*max-block-size:\s*40dvh;[^}]*overflow-y:\s*auto/s,
    );
    expect(css).toMatch(
      /@container\s+workbench\s*\(inline-size\s*<=\s*56rem\)[\s\S]*\.radioGrid\s*\{[^}]*overflow-x:\s*auto;[^}]*max-inline-size:\s*100%;[^}]*padding:\s*0\.375rem;[^}]*scroll-padding-inline:\s*0\.375rem/s,
    );
    expect(css).toMatch(
      /@container\s+workbench\s*\(inline-size\s*<=\s*56rem\)[\s\S]*\.radioCard\s*\{[^}]*flex:\s*0\s+0\s+4\.25rem/s,
    );
    expect(css).toMatch(/\.radioCard:has\(input:checked\)/);
    expect(css).toMatch(/\.radioCardSelected:hover/);
    expect(css).toMatch(/\.radioCard:has\(input:focus-visible\)/);
    expect(css).toMatch(/\.toolBtn\[aria-pressed='true'\]/);

    expect(cropCss).toMatch(
      /@container\s+workbench\s*\(inline-size\s*<=\s*56rem\)[\s\S]*\.stage\s*\{[^}]*padding:\s*0\.75rem;[^}]*min-block-size:\s*14rem/s,
    );
    expect(appCss).toMatch(/\.workbench\s*\{[^}]*min-inline-size:\s*0;[^}]*max-inline-size:\s*100%/s);
    expect(appCss).toMatch(/\.body\s*\{[^}]*min-inline-size:\s*0;[^}]*max-inline-size:\s*100%/s);

    const definedTokens = new Set(
      Array.from(tokensCss.matchAll(/(--[a-z0-9-]+)\s*:/gi), (m) => m[1]),
    );
    for (const src of [css, cropCss, appCss]) {
      for (const m of src.matchAll(/var\((--[a-z0-9-]+)\)/gi)) {
        expect(definedTokens.has(m[1]), `Undefined CSS token ${m[1]}`).toBe(true);
      }
    }

    const checkedBlockMatch = css.match(/\.radioCard:has\(input:checked\)[^{]*\{([^}]*)\}/s);
    expect(checkedBlockMatch).not.toBeNull();
    expect(checkedBlockMatch![1]).not.toMatch(/font-weight\s*:/);
    expect(checkedBlockMatch![1]).not.toMatch(/padding\s*:/);
    expect(checkedBlockMatch![1]).not.toMatch(/border-width\s*:/);
  });
});

describe('CropStage before/after Compare mode', () => {
  it('displays originalPreviewUrl and Original badge when isComparing is true, and previewUrl when false', () => {
    const { rerender } = render(
      <CropStage
        sourceBlob={new Blob(['x'], { type: 'image/jpeg' })}
        quad={FALLBACK_QUAD}
        rotation={0}
        mode="enhance"
        previewUrl="blob:enhanced"
        originalPreviewUrl="blob:original"
        isComparing={false}
        onQuadChange={vi.fn()}
      />,
    );

    const img = screen.getByRole('img');
    expect(img).toHaveAttribute('src', 'blob:enhanced');
    expect(screen.queryByText('Original')).toBeNull();

    rerender(
      <CropStage
        sourceBlob={new Blob(['x'], { type: 'image/jpeg' })}
        quad={FALLBACK_QUAD}
        rotation={0}
        mode="enhance"
        previewUrl="blob:enhanced"
        originalPreviewUrl="blob:original"
        isComparing={true}
        onQuadChange={vi.fn()}
      />,
    );

    expect(screen.getByRole('img')).toHaveAttribute('src', 'blob:original');
    expect(screen.getByText('Original')).toBeInTheDocument();

    // When originalPreviewUrl is null even with isComparing=true, falls back cleanly to processed previewUrl without Original badge
    rerender(
      <CropStage
        sourceBlob={new Blob(['x'], { type: 'image/jpeg' })}
        quad={FALLBACK_QUAD}
        rotation={0}
        mode="enhance"
        previewUrl="blob:enhanced"
        originalPreviewUrl={null}
        isComparing={true}
        onQuadChange={vi.fn()}
      />,
    );

    expect(screen.getByRole('img')).toHaveAttribute('src', 'blob:enhanced');
    expect(screen.getByAltText('Processed document preview')).toBeInTheDocument();
    expect(screen.queryByText('Original')).toBeNull();
  });
});
