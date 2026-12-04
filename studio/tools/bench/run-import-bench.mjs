#!/usr/bin/env node
/**
 * Import benchmark (ADR 016 stage 2b), through tools/bench/import-bench.html in one browser profile:
 *
 * - import: a minute of the same music-like stereo source at 44.1 kHz in each format, imported
 *   as the library imports it: time per minute of audio, the decoder it took, the bytes kept
 *   (the original as imported and the conformed copy);
 * - open: a project of 20 clips of 4-minute MP3s, loaded by the engine until every clip is
 *   ready, as audio was kept before this stage (blobs, decoded on open) and after its move to
 *   the files (the conformed copies, read): each in a fresh page, so nothing is in memory.
 *
 * Prints a Markdown table for docs/bench/import.md. Manual, not in CI. FFmpeg makes the files
 * in .visual/import-bench/ (kept between runs).
 *
 *   npm run dev                                   (another terminal: the page is served on :8081)
 *   node tools/bench/run-import-bench.mjs [--sources 20] [--seconds 240]
 *
 * Env: BENCH_URL (default http://127.0.0.1:8081/), CHROMIUM_PATH (a browser binary).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';

const { values } = parseArgs({
  options: {
    sources: { type: 'string', default: '20' },
    seconds: { type: 'string', default: '240' }
  }
});
const sources = Number(values.sources);
const seconds = Number(values.seconds);
const studio = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const media = path.join(studio, '.visual', 'import-bench');
const base = new URL('/', process.env.BENCH_URL ?? 'http://127.0.0.1:8081/');

/** A music-like stereo source: a tone, its overtones and some noise, of `length` seconds */
const SOURCE = length => [
  '-f',
  'lavfi',
  '-i',
  `aevalsrc=0.3*sin(2*PI*220*t)+0.15*sin(2*PI*660*t)+0.05*sin(2*PI*1980*t)|0.3*sin(2*PI*330*t)+0.1*sin(2*PI*990*t):s=44100:d=${length}`,
  '-f',
  'lavfi',
  '-i',
  `anoisesrc=d=${length}:c=pink:r=44100:a=0.05`,
  '-filter_complex',
  '[0][1]amix=inputs=2:normalize=0',
  '-ar',
  '44100'
];

const FORMATS = {
  'minute.mp3': ['-c:a', 'libmp3lame', '-b:a', '192k'],
  'minute.m4a': ['-c:a', 'aac', '-b:a', '192k'],
  'minute.opus': ['-c:a', 'libopus', '-b:a', '128k', '-ar', '48000'],
  'minute.flac': ['-c:a', 'flac', '-sample_fmt', 's16'],
  'minute-16.wav': ['-c:a', 'pcm_s16le'],
  'minute-24.wav': ['-c:a', 'pcm_s24le'],
  'minute.aiff': ['-c:a', 'pcm_s16be', '-f', 'aiff'],
  'minute.ogg': ['-c:a', 'libvorbis', '-q:a', '5']
};

mkdirSync(media, { recursive: true });
const make = (name, length, args) => {
  const target = path.join(media, name);
  if (!existsSync(target)) {
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...SOURCE(length), ...args, target]);
  }
  return new URL(`.visual/import-bench/${name}`, base).pathname;
};
const files = Object.entries(FORMATS).map(([name, args]) => ({ name, url: make(name, 60, args) }));
const song = make(`song-${seconds}.mp3`, seconds, FORMATS['minute.mp3']);

const profile = mkdtempSync(path.join(os.tmpdir(), 'import-bench-'));
const context = await chromium.launchPersistentContext(profile, {
  executablePath: process.env.CHROMIUM_PATH || undefined,
  headless: true
});
const page = async () => {
  const opened = await context.newPage();
  opened.setDefaultTimeout(0);
  await opened.goto(new URL('tools/bench/import-bench.html', base).href, { waitUntil: 'load' });
  await opened.waitForFunction(() => 'openBench' in window);
  return opened;
};

try {
  const first = await page();
  const imports = await first.evaluate(options => window.importBench(options), { files });
  const ids = await first.evaluate(options => window.storeLegacy(options), { url: song, sources });
  await first.close();

  const before = await page();
  const openBefore = await before.evaluate(options => window.openBench(options), { ids, seconds });
  const migration = await before.evaluate(() => window.migrateBench());
  await before.close();

  const after = await page();
  const openAfter = await after.evaluate(options => window.openBench(options), { ids, seconds });
  await after.close();

  const mb = bytes => (bytes == null ? '—' : `${(bytes / 1e6).toFixed(1)} MB`);
  console.log(
    `\nMachine: ${os.cpus()[0].model}, ${os.cpus().length} threads; ${context.browser()?.version() ?? 'Chromium'}\n`
  );
  console.log('| Format | Decoder | Import, per minute of audio | Original | Conformed copy |');
  console.log('|---|---|---|---|---|');
  for (const result of imports) {
    const perMinute = result.ms / (result.seconds / 60);
    console.log(
      `| ${result.name} | ${result.decoder} | ${(perMinute / 1000).toFixed(2)} s | ${mb(result.originalBytes)} | ${mb(result.conformedBytes)} |`
    );
  }
  console.log(`\nOpening ${sources} clips of ${seconds} s (MP3):`);
  console.log(
    `- kept as before (blobs, decoded): ${(openBefore.ms / 1000).toFixed(1)} s, ${openBefore.failed} failed`
  );
  console.log(
    `- moved to their files: ${(migration.ms / 1000).toFixed(1)} s for ${migration.moved}, ${migration.failed} failed`
  );
  console.log(
    `- after the move (conformed copies, read): ${(openAfter.ms / 1000).toFixed(1)} s, ${openAfter.failed} failed`
  );
} finally {
  await context.close();
  rmSync(profile, { recursive: true, force: true });
}
