import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FILTER_SETTINGS,
  FALLBACK_QUAD,
  FULL_QUAD,
  MAX_DETECT_EDGE,
  MAX_PREVIEW_EDGE,
  MAX_SOURCE_EDGE,
  MAX_UPLOAD_BYTES,
  ProcessingCancelledError,
} from '../../src/cv/types';

describe('DocuLens core constants and design tokens', () => {
  it('exposes spec-aligned constants and defaults', () => {
    expect(DEFAULT_FILTER_SETTINGS).toEqual({
      preset: 'enhance',
      brightness: 0,
      contrast: 0,
    });
    expect(FALLBACK_QUAD).toEqual([
      { x: 0.08, y: 0.08 },
      { x: 0.92, y: 0.08 },
      { x: 0.92, y: 0.92 },
      { x: 0.08, y: 0.92 },
    ]);
    expect(FULL_QUAD).toEqual([
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ]);
    expect(MAX_SOURCE_EDGE).toBe(2400);
    expect(MAX_PREVIEW_EDGE).toBe(1000);
    expect(MAX_DETECT_EDGE).toBe(512);
    expect(MAX_UPLOAD_BYTES).toBe(30 * 1024 * 1024);

    const err = new ProcessingCancelledError('req-1');
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('ProcessingCancelledError');
  });

  it('defines light, dark, forced-colors, and coarse-pointer tokens in CSS', () => {
    const tokens = readFileSync(resolve('src/styles/tokens.css'), 'utf8');
    const dialog = readFileSync(resolve('src/styles/dialog.css'), 'utf8');
    const confirmDialogCss = readFileSync(resolve('src/components/ConfirmDialog.module.css'), 'utf8');

    expect(tokens).toContain('--desk-canvas: #E6EAEF');
    expect(tokens).toContain('--reg-cobalt: #0E5CAD');
    expect(tokens).toContain('--alert-crimson: #B42318');
    expect(tokens).toContain('--alert-crimson-ink: #FFFFFF');
    expect(tokens).toContain('--border-control: #6E7D91');
    expect(tokens).toContain('prefers-color-scheme: dark');
    expect(tokens).toMatch(
      /@media\s*\(prefers-color-scheme:\s*dark\)[\s\S]*--alert-crimson:\s*#F97066[\s\S]*--alert-crimson-ink:\s*#0B1522/,
    );
    expect(tokens).toContain('forced-colors: active');
    expect(tokens).toContain('--target-size: 44px');
    expect(tokens).toContain('IBM Plex Sans');

    expect(confirmDialogCss).toMatch(/\.destructiveBtn\s*\{[^}]*color:\s*var\(--alert-crimson-ink\)/s);

    expect(dialog).toContain('dialog:modal');
    expect(dialog).toContain('dialog::backdrop');
    expect(dialog).toContain('overscroll-behavior: contain');
  });
});
