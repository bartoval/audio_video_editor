/**
 * The import's decoding (ADR 016 stage 2b) against today's, format by format, in this browser:
 * - which formats mediabunny and WebCodecs decode here, and which fall back to `decodeAudioData`;
 * - the frames each gives at the file's own rate;
 * - alignment: the conformed copy (our decoding, our resampler) against what `decode()` gives
 *   today for the same file, by cross-correlation: saved clips point at frames of today's audio,
 *   so the offset must be 0 frames and the length the same.
 * Numbers in .visual/measures/import-decode-<browser>.json.
 */
import { describe, it, expect } from 'vitest';
import { commands } from 'vitest/browser';
import { decode, PROJECT_RATE } from '../../src/lib/audio/engine';
import { decodeSource, UndecodableError } from '../../src/lib/audio/conform/decodeSource';
import { loadResampler } from '../../src/lib/audio/resampler/resampler';
import resamplerUrl from '../../src/lib/audio/resampler/resampler.wasm?url';
import mp3 from '../fixtures/audio/source.mp3?url';
import m4a from '../fixtures/audio/source.m4a?url';
import aac from '../fixtures/audio/source.aac?url';
import ogg from '../fixtures/audio/source.ogg?url';
import opus from '../fixtures/audio/source.opus?url';
import flac16 from '../fixtures/audio/source-16.flac?url';
import flac24 from '../fixtures/audio/source-24.flac?url';

const browser = /Firefox/.test(navigator.userAgent) ? 'firefox' : 'chromium';
const FILES = { mp3, m4a, aac, ogg, opus, flac16, flac24 };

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
  if (format === 'wav') {
    const head = new DataView(new ArrayBuffer(44));
    const text = (at, value) =>
      [...value].forEach((ch, k) => head.setUint8(at + k, ch.charCodeAt(0)));
    text(0, 'RIFF');
    head.setUint32(4, 36 + body.length, true);
    text(8, 'WAVEfmt ');
    head.setUint32(16, 16, true);
    head.setUint16(20, bits === 32 ? 3 : 1, true);
    head.setUint16(22, channels.length, true);
    head.setUint32(24, rate, true);
    head.setUint32(28, rate * channels.length * bytesPer, true);
    head.setUint16(32, channels.length * bytesPer, true);
    head.setUint16(34, bits, true);
    text(36, 'data');
    head.setUint32(40, body.length, true);
    return new Blob([head, body], { type: 'audio/wav' });
  }
  // AIFF: big-endian, the rate as an 80-bit extended float
  const head = new DataView(new ArrayBuffer(54));
  const text = (at, value) =>
    [...value].forEach((ch, k) => head.setUint8(at + k, ch.charCodeAt(0)));
  text(0, 'FORM');
  head.setUint32(4, 46 + body.length);
  text(8, 'AIFFCOMM');
  head.setUint32(16, 18);
  head.setUint16(20, channels.length);
  head.setUint32(22, frames);
  head.setUint16(26, bits);
  const exponent = Math.floor(Math.log2(rate));
  head.setUint16(28, 16383 + exponent);
  head.setUint32(30, Math.round(rate * 2 ** (31 - exponent)));
  head.setUint32(34, 0);
  text(38, 'SSND');
  head.setUint32(42, 8 + body.length);
  head.setUint32(46, 0);
  head.setUint32(50, 0);
  return new Blob([head, body], { type: 'audio/aiff' });
};

/** The decoded file through our pipeline: its own rate's frames, and the conformed copy */
const conform = async (blob, resampler) => {
  let stream = null;
  const pieces = [];
  const info = await decodeSource(
    blob,
    planes => {
      pieces.push(stream.push(planes));
    },
    ({ sampleRate, channels }) => {
      stream = resampler.open({ from: sampleRate, to: PROJECT_RATE, channels });
    }
  );
  pieces.push(stream.finish());
  stream.close();
  const interleaved = new Float32Array(pieces.reduce((sum, piece) => sum + piece.length, 0));
  pieces.reduce((at, piece) => (interleaved.set(piece, at), at + piece.length), 0);
  const left = Float32Array.from(
    { length: interleaved.length / info.channels },
    (_, i) => interleaved[i * info.channels]
  );
  return { ...info, left };
};

/** The lag of `b` against `a` with the highest correlation, within ±range frames */
const bestLag = (a, b, range = 3000) => {
  const start = 9600;
  const length = 32768;
  let best = { lag: 0, score: -Infinity };
  for (let lag = -range; lag <= range; lag++) {
    let score = 0;
    for (let i = start; i < start + length; i++) score += a[i] * (b[i + lag] ?? 0);
    if (score > best.score) best = { lag, score };
  }
  return best.lag;
};

describe(`decoding for the import, in ${browser}`, () => {
  it('reports each format, and the conformed copy against what decode() gives today', async () => {
    const resampler = await loadResampler(await (await fetch(resamplerUrl)).arrayBuffer());
    const report = {};

    const lossless = await decode(await (await fetch(flac16)).blob(), { sampleRate: 44100 });
    const stereo = [lossless.getChannelData(0), lossless.getChannelData(1)];
    const blobs = Object.fromEntries(
      await Promise.all(
        Object.entries(FILES).map(async ([name, url]) => [name, await (await fetch(url)).blob()])
      )
    );
    Object.assign(blobs, {
      wav16: pcm('wav', 16, stereo, 44100),
      wav24: pcm('wav', 24, stereo, 44100),
      wavFloat: pcm('wav', 32, stereo, 44100),
      aiff16: pcm('aiff', 16, stereo, 44100),
      aiff24: pcm('aiff', 24, stereo, 44100),
      wavMono: pcm('wav', 16, [stereo[0]], 44100),
      wav6Channels: pcm('wav', 16, [...stereo, ...stereo, ...stereo], 44100)
    });

    // The source's true timing: the lossless file, as decode() gives it today
    const source = (await decode(blobs.flac16)).getChannelData(0);

    for (const [name, blob] of Object.entries(blobs)) {
      const today = await decode(blob).catch(error => ({ error: String(error?.message ?? error) }));
      const entry =
        'error' in today
          ? { today: today.error }
          : {
              todayFrames: today.length,
              todayChannels: today.numberOfChannels,
              todayLagFromSource: bestLag(source, today.getChannelData(0))
            };
      try {
        const ours = await conform(blob, resampler);
        // What the container says of its length, as mediabunny reads it
        const { ALL_FORMATS, BlobSource, Input } = await import('mediabunny');
        const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
        const track = await input.getPrimaryAudioTrack().catch(() => null);
        entry.containerSeconds = track && {
          metadata: await track.getDurationFromMetadata(),
          lastPacketEnd: await track.computeDuration()
        };
        input.dispose();
        const native = await decode(blob, { sampleRate: ours.sampleRate }).catch(() => null);
        Object.assign(entry, {
          decoder: 'mediabunny',
          codec: ours.codec,
          rate: ours.sampleRate,
          channels: ours.channels,
          framesAtOwnRate: ours.frames,
          decodeAudioDataAtOwnRate: native?.length ?? null,
          conformedFrames: ours.left.length,
          oursLagFromSource: bestLag(source, ours.left),
          lagFrames: 'error' in today ? null : bestLag(today.getChannelData(0), ours.left)
        });
      } catch (error) {
        if (!(error instanceof UndecodableError)) throw error;
        entry.decoder = `falls back: ${error.message}`;
      }
      report[name] = entry;
    }

    await commands.writeFile(
      `.visual/measures/import-decode-${browser}.json`,
      JSON.stringify(report, null, 2)
    );
    expect(Object.keys(report)).toHaveLength(Object.keys(blobs).length);
  }, 120000);
});
