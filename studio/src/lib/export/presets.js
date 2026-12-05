// @ts-check

import { LABEL } from '../../config/constants';

/**
 * The export's presets (ADR 022): a format, and what a file must meet. A preset never changes
 * the audio beyond its format: nothing is normalized on export; the report says what is out of
 * spec, and Match target on Master is the fix.
 *
 * @typedef {import('./wav').BitDepth} BitDepth
 * @typedef {'streaming' | 'cd' | 'broadcast' | 'archive' | 'custom'} PresetId
 * @typedef {{ bits: BitDepth, sampleRate: number }} ExportFormat - 32 bits: float
 *
 * @typedef {Object} Preset
 * @property {PresetId} id
 * @property {string} name
 * @property {ExportFormat | null} format - null: the caller's (Custom)
 * @property {{ target: number, tolerance: number } | null} loudness - integrated LUFS, ± LU
 * @property {number | null} truePeak - the most, dBTP
 */

/** The rates a file can have: the project's, as rendered, or a CD's */
export const SAMPLE_RATES = [48000, 44100];
/** @type {BitDepth[]} */
export const BIT_DEPTHS = [32, 24, 16];

/** @type {Preset[]} */
export const PRESETS = [
  {
    id: 'streaming',
    name: LABEL.EXPORT_PRESETS.streaming,
    format: { bits: 24, sampleRate: 48000 },
    loudness: { target: -14, tolerance: 1 },
    truePeak: -1
  },
  {
    id: 'cd',
    name: LABEL.EXPORT_PRESETS.cd,
    format: { bits: 16, sampleRate: 44100 },
    loudness: null,
    truePeak: null
  },
  {
    id: 'broadcast',
    name: LABEL.EXPORT_PRESETS.broadcast,
    format: { bits: 24, sampleRate: 48000 },
    // EBU R128: −23 LUFS ± 0.5 LU for a file
    loudness: { target: -23, tolerance: 0.5 },
    truePeak: -1
  },
  {
    id: 'archive',
    name: LABEL.EXPORT_PRESETS.archive,
    format: { bits: 32, sampleRate: 48000 },
    loudness: null,
    truePeak: null
  },
  { id: 'custom', name: LABEL.EXPORT_PRESETS.custom, format: null, loudness: null, truePeak: null }
];

/**
 * A preset by its id
 * @param {PresetId} id
 * @returns {Preset}
 */
export const presetOf = id => {
  const preset = PRESETS.find(each => each.id === id);
  if (!preset) throw new Error(`No export preset "${id}"`);
  return preset;
};

/**
 * Why a format cannot be written, or null
 * @param {Partial<ExportFormat> | null | undefined} format
 */
export const invalidFormat = format =>
  !format || !BIT_DEPTHS.includes(/** @type {BitDepth} */ (format.bits))
    ? `the bit depth must be ${BIT_DEPTHS.join(', ')}`
    : !SAMPLE_RATES.includes(/** @type {number} */ (format.sampleRate))
      ? `the sample rate must be ${SAMPLE_RATES.join(' or ')} Hz`
      : null;
