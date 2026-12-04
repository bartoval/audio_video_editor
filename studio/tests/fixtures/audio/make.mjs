#!/usr/bin/env node
/**
 * Makes the audio fixtures of the import tests (ADR 016 stage 2b) with FFmpeg's encoders, from
 * the source in source.mjs: the compressed formats from its 1.5 s, the AIFF variants from its
 * first 0.1 s. The files are committed, so every run reads the same bytes; a file that exists is
 * kept: delete it to make it again.
 *
 *   node tests/fixtures/audio/make.mjs
 *
 * PCM WAV is written by the tests themselves.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RATE, source } from './source.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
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
  'source-24.flac': ['-c:a', 'flac', '-sample_fmt', 's32', '-bits_per_raw_sample', '24'],
  // No trim information, or one we do not trust: these go through decodeAudioData
  'noxing.mp3': ['-c:a', 'libmp3lame', '-b:a', '192k', '-write_xing', '0'],
  'noedit.m4a': ['-c:a', 'aac', '-b:a', '192k', '-use_editlist', '0'],
  'offset.opus': ['-c:a', 'libopus', '-b:a', '128k', '-output_ts_offset', '0.25'],
  // A length that is no round number of milliseconds or of codec frames
  'odd.mp3': ['-af', 'atrim=end_sample=66127', '-c:a', 'libmp3lame', '-b:a', '192k'],
  'odd.m4a': ['-af', 'atrim=end_sample=66127', '-c:a', 'aac', '-b:a', '192k'],
  'odd.opus': ['-af', 'atrim=end_sample=66127', '-c:a', 'libopus', '-b:a', '128k'],
  'short-8.aiff': ['-t', '0.1', '-c:a', 'pcm_s8', '-f', 'aiff'],
  'short-16.aiff': ['-t', '0.1', '-c:a', 'pcm_s16be', '-f', 'aiff'],
  'short-24.aiff': ['-t', '0.1', '-c:a', 'pcm_s24be', '-f', 'aiff'],
  'short-32.aiff': ['-t', '0.1', '-c:a', 'pcm_s32be', '-f', 'aiff'],
  'short-sowt.aifc': ['-t', '0.1', '-c:a', 'pcm_s16le', '-f', 'aiff'],
  'short-fl32.aifc': ['-t', '0.1', '-c:a', 'pcm_f32be', '-f', 'aiff'],
  'short-ulaw.aifc': ['-t', '0.1', '-c:a', 'pcm_mulaw', '-f', 'aiff']
};

const scratch = mkdtempSync(path.join(os.tmpdir(), 'fixtures-'));
try {
  const input = path.join(scratch, 'source.wav');
  writeFileSync(input, wav(source(), 2, RATE));
  for (const [name, args] of Object.entries(FIXTURES)) {
    if (existsSync(path.join(here, name))) continue;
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
