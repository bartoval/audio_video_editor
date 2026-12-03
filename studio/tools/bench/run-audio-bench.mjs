#!/usr/bin/env node
/**
 * Audio engine benchmark (ADR 015): for each N, a fresh browser loads N sources × 4 stems
 * (every clip with a 4-band EQ), plays them and exports them, through tools/bench/audio-engine.html.
 * Prints a Markdown table for docs/bench/audio-engine.md. Manual, not in CI.
 *
 *   npm run dev                    (another terminal: the page is served by Vite on :8081)
 *   npm run bench:audio            sizes 5,10,20,40,80, sources 240 s, 60 s of playback
 *   npm run bench:audio -- --sizes 5,10 --seconds 60 --play 10 --max-gb 4
 *
 * N whose decoded audio would pass --max-gb (default 8) are not run: they would exhaust the
 * machine's memory. Env: BENCH_URL (default http://127.0.0.1:8081/), CHROMIUM_PATH (a browser
 * binary, e.g. /usr/bin/google-chrome; default: Playwright's Chromium).
 */
import { readFileSync } from 'node:fs';
import os from 'node:os';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';

const { values } = parseArgs({
  options: {
    sizes: { type: 'string', default: '5,10,20,40,80' },
    seconds: { type: 'string', default: '240' },
    play: { type: 'string', default: '60' },
    'max-gb': { type: 'string', default: '8' }
  }
});
const sizes = values.sizes.split(',').map(Number);
const seconds = Number(values.seconds);
const playSeconds = Number(values.play);
const maxBytes = Number(values['max-gb']) * 1e9;
const url = new URL(
  'tools/bench/audio-engine.html',
  process.env.BENCH_URL ?? 'http://127.0.0.1:8081/'
);

/** Decoded stereo float32 at 48 kHz */
const decodedBytes = sources => sources * 4 * seconds * 48000 * 2 * 4;
const gb = bytes => (bytes == null ? 'n/a' : `${(bytes / 1e9).toFixed(2)} GB`);
const ms = value => (value == null ? 'n/a' : `${Math.round(value)} ms`);
const s = value => (value == null ? 'n/a' : `${(value / 1000).toFixed(1)} s`);

/** Memory the system could still give, bytes (Linux) */
const available = () => {
  const line = readFileSync('/proc/meminfo', 'utf8').match(/MemAvailable:\s+(\d+) kB/);
  return line ? Number(line[1]) * 1024 : null;
};

const launch = () =>
  chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: ['--autoplay-policy=no-user-gesture-required']
  });

const rows = [];
let browserVersion = '';

for (const sources of sizes) {
  if (decodedBytes(sources) > maxBytes) {
    rows.push({ sources, skipped: `not run: needs ${gb(decodedBytes(sources))} decoded` });
    console.log(`N=${sources}: skipped (${gb(decodedBytes(sources))} > --max-gb)`);
    continue;
  }

  const browser = await launch();
  browserVersion = browser.version();
  const page = await browser.newPage();
  page.setDefaultTimeout(0);
  console.log(`N=${sources}: running…`);

  try {
    await page.goto(url.href, { waitUntil: 'load' });
    await page.waitForFunction(() => 'loadBench' in window);
    const before = available();
    const loaded = await page.evaluate(options => window.loadBench(options), { sources, seconds });
    const after = available();
    const played = await page.evaluate(play => window.playBench(play), playSeconds);
    const exported = await page.evaluate(() => window.exportBench());
    const result = {
      ...loaded,
      systemMemoryBytes: before != null && after != null ? before - after : null,
      ...played,
      ...exported
    };
    rows.push(result);
    console.log(JSON.stringify(result));
  } catch (error) {
    rows.push({ sources, skipped: `failed: ${error.message.split('\n')[0]}` });
    console.log(`N=${sources}: failed: ${error.message}`);
  } finally {
    await browser.close();
  }
}

console.log(
  `\nMachine: ${os.cpus()[0].model}, ${os.cpus().length} threads, ${gb(os.totalmem())} RAM, ${os.type()} ${os.release()}`
);
console.log(`Browser: ${browserVersion}; sources ${seconds} s, ${playSeconds} s of playback\n`);
console.log(
  '| N | Clips | Decoded audio | Memory taken | JS memory | Load | Play to sound | Late seconds | Audio behind | Export (× real time) |'
);
console.log('|---|---|---|---|---|---|---|---|---|---|');
for (const result of rows) {
  if (result.skipped) {
    console.log(`| ${result.sources} | ${result.sources * 4} | ${result.skipped} ||||||||`);
    continue;
  }
  console.log(
    `| ${result.sources} | ${result.clips} | ${gb(result.decodedBytes)} | ${gb(result.systemMemoryBytes)} | ${gb(result.jsMemoryBytes)} | ${s(result.loadMs)} | ${ms(result.firstSoundMs)} | ${result.lateSeconds} of ${result.measuredSeconds} | ${ms(result.behindMs)} | ${s(result.exportMs)} (${(result.exportMs / 1000 / seconds).toFixed(3)}) |`
  );
}
