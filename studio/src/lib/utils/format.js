export const formatBytes = bytes => {
  if (!bytes) {
    return '';
  }

  if (bytes < 1024) {
    return `${bytes} B`;
  }

  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }

  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};

/** Whole megabytes, as formatBytes counts them: a download's size at a glance */
export const toMegabytes = bytes => Math.round(bytes / (1024 * 1024));

export const formatSampleRate = rate => {
  if (!rate) {
    return '';
  }

  return `${(rate / 1000).toFixed(1)} kHz`;
};

export const formatBitrate = bitrate => {
  if (!bitrate) {
    return '';
  }

  return `${bitrate} kbps`;
};

/**
 * A frequency: whole hertz under 1 kHz, then kilohertz to three figures (1.25 kHz, 12.5 kHz)
 * @param {number} hz
 * @returns {string}
 */
export const formatHz = hz =>
  hz >= 1000 ? `${Number((hz / 1000).toPrecision(3))} kHz` : `${Math.round(hz)} Hz`;

/** Floating point leaves 0.29 * 100 at 28.999…: a time this close under a unit is that unit */
const FLOAT_SLACK = 1e-6;

/**
 * A time as minutes and seconds, then as many decimals as asked: `mm:ss.cc`. Minutes go on past
 * an hour (65:00). Rounded once, on the whole time: down by default, as a clock shows the time
 * gone (12.5 s is 00:12); to the nearest for a label that marks a point (59.996 s with 2
 * decimals is 01:00.00). Not a number: dashes in the same shape.
 * @param {number} seconds
 * @param {{ decimals?: number, padMinutes?: boolean, rounding?: 'down' | 'nearest' }} [options]
 *   padMinutes false: `m:ss`
 * @returns {string}
 */
export const formatTime = (
  seconds,
  { decimals = 0, padMinutes = true, rounding = 'down' } = {}
) => {
  const fraction = decimals > 0 ? `.${'-'.repeat(decimals)}` : '';

  if (!Number.isFinite(seconds)) {
    return `${padMinutes ? '--' : '-'}:--${fraction}`;
  }

  const unit = 10 ** decimals;
  const units =
    rounding === 'nearest' ? Math.round(seconds * unit) : Math.floor(seconds * unit + FLOAT_SLACK);
  const totalSeconds = Math.floor(units / unit);
  const minutes = String(Math.floor(totalSeconds / 60));
  const secs = String(totalSeconds % 60).padStart(2, '0');
  const decimalsPart = decimals > 0 ? `.${String(units % unit).padStart(decimals, '0')}` : '';

  return `${padMinutes ? minutes.padStart(2, '0') : minutes}:${secs}${decimalsPart}`;
};

export const buildMetaString = ({
  format,
  bitrate,
  sampleRate,
  channelLayout,
  channels,
  bitDepth
}) => {
  const formatUpper = format && format.toUpperCase();
  const derivedLayout =
    channelLayout ||
    (channels === 1 ? 'mono' : channels === 2 ? 'stereo' : channels ? `${channels}ch` : null);

  const parts = [
    formatUpper,
    bitDepth && `${bitDepth}-bit`,
    bitrate && formatBitrate(bitrate),
    sampleRate && formatSampleRate(sampleRate),
    derivedLayout
  ].filter(Boolean);

  return parts.join(' • ');
};

const STANDARD_RATIOS = [
  { width: 32, height: 9 },
  { width: 21, height: 9 },
  { width: 16, height: 9 },
  { width: 16, height: 10 },
  { width: 3, height: 2 },
  { width: 4, height: 3 },
  { width: 5, height: 4 },
  { width: 1, height: 1 },
  { width: 4, height: 5 },
  { width: 3, height: 4 },
  { width: 2, height: 3 },
  { width: 10, height: 16 },
  { width: 9, height: 16 },
  { width: 9, height: 21 }
];

const RATIO_TOLERANCE = 0.015;

const gcd = (valA, valB) => (valB === 0 ? valA : gcd(valB, valA % valB));

export const formatAspectRatio = ratio => {
  if (!ratio) {
    return '';
  }

  const [rawWidth, rawHeight] = ratio.split(':').map(Number);

  if (!rawWidth || !rawHeight) {
    return ratio;
  }

  const divisor = gcd(rawWidth, rawHeight);
  const simpleWidth = rawWidth / divisor;
  const simpleHeight = rawHeight / divisor;

  if (simpleWidth <= 100 && simpleHeight <= 100) {
    return `${simpleWidth}:${simpleHeight}`;
  }

  const decimal = rawWidth / rawHeight;

  for (const { width, height } of STANDARD_RATIOS) {
    if (Math.abs(decimal - width / height) < RATIO_TOLERANCE) {
      return `${width}:${height}`;
    }
  }

  return `${simpleWidth}:${simpleHeight}`;
};

/** Decibels and loudness are stepped and shown to a tenth: a fader moves their value smoothly */
const TENTHS = 10;

/** The step of every control in decibels */
export const DB_STEP = 1 / TENTHS;

/**
 * A value to its tenth; `|| 0`: never −0
 * @param {number} value
 */
export const roundTenth = value => Math.round(value * TENTHS) / TENTHS || 0;

/**
 * A level as shown, always with a tenth (so no digit comes and goes as it moves) and a
 * typographic minus: "−17.8"
 * @param {number} value
 */
export const formatTenths = value => roundTenth(value).toFixed(1).replace('-', '−');

/**
 * Decibels as shown: "−6.0 dB"; signed, a + above 0 for a gain that goes both ways
 * @param {number} db
 * @param {{ signed?: boolean }} [options]
 */
export const formatDb = (db, { signed = false } = {}) =>
  `${signed && roundTenth(db) > 0 ? '+' : ''}${formatTenths(db)} dB`;
