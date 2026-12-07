import { useId } from 'react';
import type { FilterPreset, FilterSettings } from '../cv/types';
import type { WorkspaceMode } from '../state/sessionStore';
import styles from './InspectorRail.module.css';

export type FilterThumbUrls = Partial<Record<FilterPreset, string>>;

const FILTER_OPTIONS: Array<{ value: FilterPreset; label: string }> = [
  { value: 'enhance', label: 'Enhance' },
  { value: 'lighten', label: 'Lighten' },
  { value: 'bw', label: 'B&W' },
  { value: 'grayscale', label: 'Grayscale' },
  { value: 'original', label: 'Original' },
];

interface InspectorRailProps {
  mode: WorkspaceMode;
  filter: FilterSettings;
  filterThumbs?: FilterThumbUrls;
  isComparing?: boolean;
  onToggleCompare?: () => void;
  onFilterChange: (next: FilterSettings) => void;
  onEditCrop: () => void;
  onApplyCrop: () => void;
  onRotate: () => void;
  onAutoDetect: () => void;
  onFullFrame: () => void;
}

/** Side/bottom inspector rail providing mode actions, filter preset choice cards, and contrast/brightness sliders. */
export function InspectorRail({
  mode,
  filter,
  filterThumbs,
  isComparing,
  onToggleCompare,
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
            {onToggleCompare ? (
              <button
                type="button"
                className={styles.toolBtn}
                aria-pressed={Boolean(isComparing)}
                onClick={onToggleCompare}
              >
                Compare
              </button>
            ) : null}
          </>
        )}
      </div>

      <fieldset className={styles.fieldset}>
        <legend className={styles.legend}>Filter</legend>
        <div className={styles.radioGrid}>
          {FILTER_OPTIONS.map((opt) => {
            const isSelected = filter.preset === opt.value;
            const thumbUrl = filterThumbs?.[opt.value];
            return (
              <label
                key={opt.value}
                className={
                  isSelected
                    ? `${styles.radioCard} ${styles.radioCardSelected}`
                    : styles.radioCard
                }
              >
                <input
                  type="radio"
                  name="doculens-filter"
                  value={opt.value}
                  checked={isSelected}
                  onChange={() => onFilterChange({ ...filter, preset: opt.value })}
                  className={styles.radioInput}
                />
                {thumbUrl ? (
                  <img src={thumbUrl} alt="" className={styles.thumbPreview} />
                ) : (
                  <span className={styles.thumbPlaceholder} aria-hidden="true" />
                )}
                <span className={styles.checkMark} aria-hidden="true">
                  ✓
                </span>
                <span className={styles.presetName}>{opt.label}</span>
              </label>
            );
          })}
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
