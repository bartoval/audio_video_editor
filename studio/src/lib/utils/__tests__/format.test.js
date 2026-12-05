import { describe, it, expect, vi } from 'vitest';
import {
  formatBytes,
  toMegabytes,
  formatSampleRate,
  formatBitrate,
  formatTime,
  formatHz,
  buildMetaString,
  DB_STEP,
  roundTenth,
  formatTenths,
  formatDb
} from '../format.js';

describe('format utilities', () => {
  describe('formatBytes', () => {
    it('formats bytes correctly', () => {
      expect(formatBytes(500)).toBe('500 B');
      expect(formatBytes(1024)).toBe('1.0 KB');
      expect(formatBytes(1536)).toBe('1.5 KB');
      expect(formatBytes(1048576)).toBe('1.0 MB');
      expect(formatBytes(1073741824)).toBe('1.00 GB');
    });

    it('rounds to whole megabytes, counted as formatBytes counts them', () => {
      expect(toMegabytes(304321552)).toBe(290);
      expect(toMegabytes(81209856)).toBe(77);
      expect(toMegabytes(0)).toBe(0);
    });

    it('returns empty string for falsy values', () => {
      expect(formatBytes(0)).toBe('');
      expect(formatBytes(null)).toBe('');
      expect(formatBytes(undefined)).toBe('');
    });
  });

  describe('formatSampleRate', () => {
    it('formats sample rate in kHz', () => {
      expect(formatSampleRate(44100)).toBe('44.1 kHz');
      expect(formatSampleRate(48000)).toBe('48.0 kHz');
      expect(formatSampleRate(96000)).toBe('96.0 kHz');
    });

    it('returns empty string for falsy values', () => {
      expect(formatSampleRate(0)).toBe('');
      expect(formatSampleRate(null)).toBe('');
    });

    it('handles valid rates', () => {
      expect(formatSampleRate(1000)).toBe('1.0 kHz');
    });
  });

  describe('formatBitrate', () => {
    it('formats bitrate in kbps (no conversion)', () => {
      expect(formatBitrate(128)).toBe('128 kbps');
      expect(formatBitrate(320)).toBe('320 kbps');
      expect(formatBitrate(256)).toBe('256 kbps');
    });

    it('returns empty string for falsy values', () => {
      expect(formatBitrate(0)).toBe('');
      expect(formatBitrate(null)).toBe('');
    });
  });

  describe('formatHz', () => {
    it('shows whole hertz under 1 kHz, then kilohertz to three figures', () => {
      expect(formatHz(440.4)).toBe('440 Hz');
      expect(formatHz(1000)).toBe('1 kHz');
      expect(formatHz(1250)).toBe('1.25 kHz');
      expect(formatHz(12500)).toBe('12.5 kHz');
    });
  });

  describe('formatTime', () => {
    it('shows mm:ss and as many decimals as asked', () => {
      expect(formatTime(0)).toBe('00:00');
      expect(formatTime(61.5, { decimals: 2 })).toBe('01:01.50');
      expect(formatTime(125.789, { decimals: 3 })).toBe('02:05.789');
      expect(formatTime(0.001, { decimals: 3 })).toBe('00:00.001');
    });

    it('goes on counting minutes past an hour', () => {
      expect(formatTime(3661, { decimals: 3 })).toBe('61:01.000');
    });

    it('rounds down, as a clock shows the time gone, without floating point slips', () => {
      expect(formatTime(12.5)).toBe('00:12');
      expect(formatTime(59.996, { decimals: 2 })).toBe('00:59.99');
      expect(formatTime(0.29, { decimals: 2 })).toBe('00:00.29');
    });

    it('rounds to the nearest when asked, once, on the whole time', () => {
      expect(formatTime(59.996, { decimals: 2, rounding: 'nearest' })).toBe('01:00.00');
      expect(formatTime(74.99999, { rounding: 'nearest' })).toBe('01:15');
    });

    it('can leave the minutes unpadded, for a label', () => {
      expect(formatTime(65, { padMinutes: false })).toBe('1:05');
    });

    it('shows dashes in the same shape when there is no time', () => {
      expect(formatTime(NaN, { decimals: 2 })).toBe('--:--.--');
      expect(formatTime(undefined)).toBe('--:--');
    });
  });

  describe('buildMetaString', () => {
    it('builds string with all metadata', () => {
      const result = buildMetaString({
        format: 'mp3',
        bitrate: 320,
        sampleRate: 44100,
        channelLayout: 'stereo',
        bitDepth: 16
      });

      expect(result).toBe('MP3 • 16-bit • 320 kbps • 44.1 kHz • stereo');
    });

    it('handles partial metadata', () => {
      const result = buildMetaString({
        format: 'wav',
        sampleRate: 48000
      });

      expect(result).toBe('WAV • 48.0 kHz');
    });

    it('derives channel layout from channels count', () => {
      expect(buildMetaString({ channels: 1 })).toBe('mono');
      expect(buildMetaString({ channels: 2 })).toBe('stereo');
      expect(buildMetaString({ channels: 6 })).toBe('6ch');
    });

    it('prefers channelLayout over derived channels', () => {
      const result = buildMetaString({
        channelLayout: '5.1',
        channels: 6
      });

      expect(result).toBe('5.1');
    });

    it('returns empty string for empty metadata', () => {
      expect(buildMetaString({})).toBe('');
    });

    it('handles null/undefined values', () => {
      const result = buildMetaString({
        format: null,
        bitrate: undefined,
        sampleRate: 44100
      });

      expect(result).toBe('44.1 kHz');
    });
  });
});

describe('decibels', () => {
  it('rounds to the tenth every decibel control steps by, never to −0', () => {
    expect(DB_STEP).toBe(0.1);
    expect(roundTenth(-6.0206)).toBe(-6);
    expect(roundTenth(0.3 + 0.0000001)).toBe(0.3);
    expect(Object.is(roundTenth(-0.04), 0)).toBe(true);
  });

  it('always shows a tenth, so no digit comes and goes as a value moves', () => {
    expect(formatTenths(-18)).toBe('−18.0');
    expect(formatTenths(-17.84)).toBe('−17.8');
    expect(formatDb(-6)).toBe('−6.0 dB');
    expect(formatDb(0)).toBe('0.0 dB');
  });

  it('signs a gain that goes both ways', () => {
    expect(formatDb(6, { signed: true })).toBe('+6.0 dB');
    expect(formatDb(0, { signed: true })).toBe('0.0 dB');
    expect(formatDb(-6, { signed: true })).toBe('−6.0 dB');
  });
});
