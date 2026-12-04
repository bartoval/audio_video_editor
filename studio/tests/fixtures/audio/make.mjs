#!/usr/bin/env node
/**
 * Makes the compressed audio fixtures of the import tests (ADR 016 stage 2b) with FFmpeg's
 * encoders, from one 1.5 s stereo source at 44.1 kHz whose features line up only one way: a
 * rising chirp and clicks on the left, bursts of noise and a low tone on the right. The files are
 * committed, so every run reads the same bytes: run this only to make them again.
 *
 *   node tests/fixtures/audio/make.mjs
 *
 * PCM WAV and AIFF are written by the tests themselves.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const RATE = 44100;
const FRAMES = Math.round(1.5 * RATE);

/** The source, interleaved float32 */
function source() {
  const samples = new Float32Array(FRAMES * 2);
  let seed = 7;
  let phase = 0;
  for (let i = 0; i < FRAMES; i++) {
    const t = i / RATE;
    // 60 Hz to 16 kHz, exponentially
    phase += (2 * Math.PI * 60 * Math.pow(16000 / 60, t / 1.5)) / RATE;
    const click = i % Math.round(0.25 * RATE) === 0 ? 0.6 : 0;
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const burst = t % 0.31 < 0.02 ? 0.4 * (seed / 2 ** 32 - 0.5) * 2 : 0;
    samples[i * 2] = 0.3 * Math.sin(phase) + click;
    samples[i * 2 + 1] = burst + 0.1 * Math.sin((2 * Math.PI * 330 * i) / RATE);
  }
  return samples;
}

/** A float32 WAV of interleaved samples */
function wav(samples, channels, rate) {
  const bytes = Buffer.alloc(44 + samples.length * 4);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(36 + samples.length * 4, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(3, 20);
  bytes.writeUInt16LE(channels, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * channels * 4, 28);
  bytes.writeUInt16LE(channels * 4, 32);
  bytes.writeUInt16LE(32, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(samples.length * 4, 40);
  Buffer.from(samples.buffer).copy(bytes, 44);
  return bytes;
}

const FIXTURES = {
  'source.mp3': ['-c:a', 'libmp3lame', '-b:a', '192k'],
  'source.m4a': ['-c:a', 'aac', '-b:a', '192k'],
  'source.aac': ['-c:a', 'aac', '-b:a', '192k', '-f', 'adts'],
  'source.ogg': ['-c:a', 'libvorbis', '-q:a', '5'],
  'source.opus': ['-c:a', 'libopus', '-b:a', '128k'],
  'source-16.flac': ['-c:a', 'flac', '-sample_fmt', 's16'],
  'source-24.flac': ['-c:a', 'flac', '-sample_fmt', 's32', '-bits_per_raw_sample', '24']
};

const scratch = mkdtempSync(path.join(os.tmpdir(), 'fixtures-'));
try {
  const input = path.join(scratch, 'source.wav');
  writeFileSync(input, wav(source(), 2, RATE));
  for (const [name, args] of Object.entries(FIXTURES)) {
    execFileSync('ffmpeg', [
      '-loglevel',
      'error',
      '-y',
      '-i',
      input,
      ...args,
      path.join(here, name)
    ]);
    console.log(name);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
