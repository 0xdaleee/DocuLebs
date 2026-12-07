import { useId } from 'react';
import type { FilterPreset, FilterSettings } from '../cv/types';
import type { WorkspaceMode } from '../state/sessionStore';
import styles from './InspectorRail.module.css';

const FILTER_OPTIONS: Array<{ value: FilterPreset; label: string }> = [
  { value: 'original', label: 'Original' },
  { value: 'magic', label: 'Magic Color' },
  { value: 'grayscale', label: 'Grayscale' },
  { value: 'bw', label: 'B&W' },
];

interface InspectorRailProps {
  mode: WorkspaceMode;
  filter: FilterSettings;
  onFilterChange: (next: FilterSettings) => void;
  onEditCrop: () => void;
  onApplyCrop: () => void;
  onRotate: () => void;
  onAutoDetect: () => void;
  onFullFrame: () => void;
}

/** Side/bottom inspector rail providing mode actions, filter preset radio group, and contrast/brightness sliders. */
export function InspectorRail({
  mode,
  filter,
  onFilterChange,
  onEditCrop,
  onApplyCrop,
  onRotate,
  onAutoDetect,
  onFullFrame,
}: InspectorRailProps) {
  const contrastId = useId();
  const brightnessId = useId();

  return (
    <aside className={styles.aside} aria-label="Page adjustments">
      <div className={styles.toolRow}>
        {mode === 'crop' ? (
          <>
            <button type="button" className={styles.toolBtn} onClick={onAutoDetect}>
              Auto-detect
            </button>
            <button type="button" className={styles.toolBtn} onClick={onFullFrame}>
              Full image
            </button>
            <button type="button" className={styles.toolBtn} onClick={onRotate}>
              Rotate 90°
            </button>
            <button type="button" className={styles.primaryToolBtn} onClick={onApplyCrop}>
              Apply crop
            </button>
          </>
        ) : (
          <>
            <button type="button" className={styles.toolBtn} onClick={onEditCrop}>
              Edit crop
            </button>
            <button type="button" className={styles.toolBtn} onClick={onRotate}>
              Rotate 90°
            </button>
          </>
        )}
      </div>

      <fieldset className={styles.fieldset}>
        <legend className={styles.legend}>Filter</legend>
        <div className={styles.radioGrid}>
          {FILTER_OPTIONS.map((opt) => (
            <label key={opt.value} className={styles.radioLabel}>
              <input
                type="radio"
                name="doculens-filter"
                value={opt.value}
                checked={filter.preset === opt.value}
                onChange={() => onFilterChange({ ...filter, preset: opt.value })}
                className={styles.radioInput}
              />
              <span>{opt.label}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className={styles.sliderGroup}>
        <label htmlFor={contrastId} className={styles.sliderLabel}>
          <span>Contrast</span>
          <span>{filter.contrast > 0 ? `+${filter.contrast}` : filter.contrast}</span>
        </label>
        <input
          id={contrastId}
          type="range"
          min={-50}
          max={50}
          step={1}
          value={filter.contrast}
          onChange={(e) => onFilterChange({ ...filter, contrast: Number(e.target.value) })}
          className={styles.slider}
        />
      </div>

      <div className={styles.sliderGroup}>
        <label htmlFor={brightnessId} className={styles.sliderLabel}>
          <span>Brightness</span>
          <span>{filter.brightness > 0 ? `+${filter.brightness}` : filter.brightness}</span>
        </label>
        <input
          id={brightnessId}
          type="range"
          min={-50}
          max={50}
          step={1}
          value={filter.brightness}
          onChange={(e) => onFilterChange({ ...filter, brightness: Number(e.target.value) })}
          className={styles.slider}
        />
      </div>
    </aside>
  );
}
