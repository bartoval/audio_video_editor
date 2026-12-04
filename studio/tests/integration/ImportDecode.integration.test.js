/**
 * The import's decoding (ADR 016 stage 2b) against today's, format by format, in this browser:
 * the conformed copy (conform(): our decoding and resampler, or the browser's decodeAudioData
 * where a file's trims are missing or not trusted) against what `decode()` gives today for the
 * same file. Saved clips point at frames of today's audio, so by cross-correlation the offset
 * must be 0 frames, and the length the same within the ±1 of the rounding rule.
 * Each file takes the decoder expected of it; AIFF, which no browser decodes, is checked against
 * the source itself. Numbers in .visual/measures/import-decode-<browser>.json.
 */
import { describe, it, expect } from 'vitest';
import { commands } from 'vitest/browser';
import { decode, PROJECT_RATE } from '../../src/lib/audio/engine';
import { conform } from '../../src/lib/audio/conform/conform';
import { loadResampler } from '../../src/lib/audio/resampler/resampler';
import resamplerUrl from '../../src/lib/audio/resampler/resampler.wasm?url';
import mp3 from '../fixtures/audio/source.mp3?url';
import m4a from '../fixtures/audio/source.m4a?url';
import aac from '../fixtures/audio/source.aac?url';
import ogg from '../fixtures/audio/source.ogg?url';
import opus from '../fixtures/audio/source.opus?url';
import flac16 from '../fixtures/audio/source-16.flac?url';
import flac24 from '../fixtures/audio/source-24.flac?url';
import noxing from '../fixtures/audio/noxing.mp3?url';
import noedit from '../fixtures/audio/noedit.m4a?url';
import offset from '../fixtures/audio/offset.opus?url';
import oddMp3 from '../fixtures/audio/odd.mp3?url';
import oddM4a from '../fixtures/audio/odd.m4a?url';
import oddOpus from '../fixtures/audio/odd.opus?url';

const browser = /Firefox/.test(navigator.userAgent) ? 'firefox' : 'chromium';

/** Each file, and the decoder it must take: ours, or the browser's (no trim we trust) */
const FILES = {
  mp3: [mp3, 'source'],
  m4a: [m4a, 'source'],
  opus: [opus, 'source'],
  flac16: [flac16, 'source'],
  flac24: [flac24, 'source'],
  oddMp3: [oddMp3, 'source'],
  oddM4a: [oddM4a, 'source'],
  oddOpus: [oddOpus, 'source'],
  aac: [aac, 'fallback'],
  ogg: [ogg, 'fallback'],
  noxing: [noxing, 'fallback'],
  noedit: [noedit, 'fallback'],
  offset: [offset, 'fallback']
};

/** PCM files of the source's samples (the 16-bit FLAC, decoded at its own rate) */
const pcm = (format, bits, channels, rate) => {
  const bytesPer = bits / 8;
  const frames = channels[0].length;
  const data = new DataView(new ArrayBuffer(frames * channels.length * bytesPer));
  const big = format === 'aiff';
  for (let i = 0; i < frames; i++) {
    channels.forEach((plane, c) => {
      const at = (i * channels.length + c) * bytesPer;
      const value = plane[i];
      if (bits === 32) data.setFloat32(at, value, true);
      else if (bits === 16) data.setInt16(at, Math.round(value * 32767), !big);
      else {
        const int = Math.round(value * 8388607);
        const bytes = [int & 255, (int >> 8) & 255, (int >> 16) & 255];
        (big ? bytes.reverse() : bytes).forEach((byte, k) => data.setUint8(at + k, byte));
      }
    });
  }
  const body = new Uint8Array(data.buffer);
  const text = (view, at, value) =>
    [...value].forEach((ch, k) => view.setUint8(at + k, ch.charCodeAt(0)));
  if (format === 'wav') {
    const head = new DataView(new ArrayBuffer(44));
    text(head, 0, 'RIFF');
    head.setUint32(4, 36 + body.length, true);
    text(head, 8, 'WAVEfmt ');
    head.setUint32(16, 16, true);
    head.setUint16(20, bits === 32 ? 3 : 1, true);
    head.setUint16(22, channels.length, true);
    head.setUint32(24, rate, true);
    head.setUint32(28, rate * channels.length * bytesPer, true);
    head.setUint16(32, channels.length * bytesPer, true);
    head.setUint16(34, bits, true);
    text(head, 36, 'data');
    head.setUint32(40, body.length, true);
    return new Blob([head, body], { type: 'audio/wav' });
  }
  // AIFF: big-endian, the rate as an 80-bit extended float
  const head = new DataView(new ArrayBuffer(54));
  text(head, 0, 'FORM');
  head.setUint32(4, 46 + body.length);
  text(head, 8, 'AIFFCOMM');
  head.setUint32(16, 18);
  head.setUint16(20, channels.length);
  head.setUint32(22, frames);
  head.setUint16(26, bits);
  const exponent = Math.floor(Math.log2(rate));
  head.setUint16(28, 16383 + exponent);
  head.setUint32(30, Math.round(rate * 2 ** (31 - exponent)));
  head.setUint32(34, 0);
  text(head, 38, 'SSND');
  head.setUint32(42, 8 + body.length);
  head.setUint32(46, 0);
  head.setUint32(50, 0);
  return new Blob([head, body], { type: 'audio/aiff' });
};

/** A file conformed as the import does it: its first channel, and what conform() reports */
const conformed = async (blob, resampler) => {
  const pieces = [];
  const result = await conform({
    file: blob,
    resampler,
    rate: PROJECT_RATE,
    decodeFallback: async sampleRate => {
      const buffer = await decode(blob, { sampleRate: sampleRate ?? PROJECT_RATE });
      return {
        sampleRate: buffer.sampleRate,
        channels: Array.from({ length: buffer.numberOfChannels }, (_, c) =>
          buffer.getChannelData(c)
        )
      };
    },
    write: (interleaved, channels) => {
      pieces.push(
        Float32Array.from(
          { length: interleaved.length / channels },
          (_, i) => interleaved[i * channels]
        )
      );
    },
    discard: () => {
      pieces.length = 0;
    }
  });
  const left = new Float32Array(pieces.reduce((sum, piece) => sum + piece.length, 0));
  pieces.reduce((at, piece) => (left.set(piece, at), at + piece.length), 0);
  return { ...result, left };
};

/**
 * The lag of `b` against `a` with the highest correlation, within ±range frames (light enough
 * not to hold up the other test files, which share this page's thread)
 */
const bestLag = (a, b, range = 2000) => {
  const start = 9600;
  const length = 8192;
  let best = { lag: 0, score: -Infinity };
  for (let lag = -range; lag <= range; lag++) {
    let score = 0;
    for (let i = start; i < start + length; i++) score += a[i] * (b[i + lag] ?? 0);
    if (score > best.score) best = { lag, score };
  }
  return best.lag;
};

describe(`decoding for the import, in ${browser}`, () => {
  it('conforms each format aligned with what decode() gives today, through the decoder expected', async () => {
    const resampler = await loadResampler(await (await fetch(resamplerUrl)).arrayBuffer());
    const fetched = async url => (await fetch(url)).blob();
    const lossless = await decode(await fetched(flac16), { sampleRate: 44100 });
    const stereo = [lossless.getChannelData(0), lossless.getChannelData(1)];
    const source = (await decode(await fetched(flac16))).getChannelData(0);

    const files = Object.fromEntries(
      await Promise.all(
        Object.entries(FILES).map(async ([name, [url, decoder]]) => [
          name,
          { blob: await fetched(url), decoder, channels: 2 }
        ])
      )
    );
    Object.assign(files, {
      wav16: { blob: pcm('wav', 16, stereo, 44100), decoder: 'source', channels: 2 },
      wav24: { blob: pcm('wav', 24, stereo, 44100), decoder: 'source', channels: 2 },
      wavFloat: { blob: pcm('wav', 32, stereo, 44100), decoder: 'source', channels: 2 },
      wavMono: { blob: pcm('wav', 16, [stereo[0]], 44100), decoder: 'source', channels: 1 },
      wav6Channels: {
        blob: pcm('wav', 16, [...stereo, ...stereo, ...stereo], 44100),
        decoder: 'source',
        channels: 6
      },
      aiff16: { blob: pcm('aiff', 16, stereo, 44100), decoder: 'source', channels: 2 },
      aiff24: { blob: pcm('aiff', 24, stereo, 44100), decoder: 'source', channels: 2 }
    });

    const report = {};
    const wrong = [];
    for (const [name, file] of Object.entries(files)) {
      const today = await decode(file.blob).catch(() => null);
      const ours = await conformed(file.blob, resampler);
      // What saved clips point at: today's audio; where today has none (AIFF), the source
      const reference = today ? today.getChannelData(0) : source;
      const entry = {
        decoder: ours.decoder,
        reason: ours.reason,
        codec: ours.codec,
        sourceRate: ours.sourceRate,
        channels: ours.channels,
        sourceFrames: ours.sourceFrames,
        frames: ours.frames,
        todayFrames: today ? today.length : null,
        lag: bestLag(reference, ours.left)
      };
      report[name] = entry;
      if (entry.decoder !== file.decoder) wrong.push(`${name}: decoded by ${entry.decoder}`);
      if (entry.channels !== file.channels) wrong.push(`${name}: ${entry.channels} channels`);
      if (entry.lag !== 0) wrong.push(`${name}: ${entry.lag} frames off`);
      if (Math.abs(entry.frames - reference.length) > 1) {
        wrong.push(`${name}: ${entry.frames} frames, ${reference.length} expected`);
      }
    }

    await commands.writeFile(
      `.visual/measures/import-decode-${browser}.json`,
      JSON.stringify(report, null, 2)
    );
    expect(wrong).toEqual([]);
  }, 120000);
});
