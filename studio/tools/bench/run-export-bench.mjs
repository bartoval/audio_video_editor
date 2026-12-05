#!/usr/bin/env node
/**
 * Export benchmark (ADR 022), through tools/bench/export-bench.html in one browser profile: a song
 * of `--minutes` with `--stems` buses, rendered alone, then exported as its mix and as its stems
 * (Streaming: 24-bit, 48 kHz). Speed as a multiple of real time; memory while it runs: the
 * renderer's resident memory (its workers included), sampled each second from /proc, and the
 * page's JS heap. Flat: the memory does not grow with the length exported.
 *
 * Prints a Markdown table for docs/bench/export.md. Manual, not in CI. The profile, with the
 * files written (some GB for an hour of stems), goes to .visual/export-bench/ and is removed after.
 *
 *   npm run dev                                   (another terminal: the page is served on :8081)
 *   node tools/bench/run-export-bench.mjs [--minutes 60] [--stems 4]
 *
 * Env: BENCH_URL (default http://127.0.0.1:8081/), CHROMIUM_PATH (a browser binary). Linux only
 * (/proc).
 */
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';

const { values } = parseArgs({
  options: {
    minutes: { type: 'string', default: '60' },
    stems: { type: 'string', default: '4' }
  }
});
const minutes = Number(values.minutes);
const stems = Number(values.stems);
const studio = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const profile = path.join(studio, '.visual', 'export-bench');
const base = new URL('/', process.env.BENCH_URL ?? 'http://127.0.0.1:8081/');

rmSync(profile, { recursive: true, force: true });
mkdirSync(profile, { recursive: true });
const context = await chromium.launchPersistentContext(profile, {
  executablePath: process.env.CHROMIUM_PATH || undefined,
  headless: true,
  args: ['--autoplay-policy=no-user-gesture-required', '--enable-precise-memory-info']
});

/** Resident memory of the browser's renderers, MB: the page and its workers */
const cdp = await context.browser()?.newBrowserCDPSession();
const rendererMb = async () => {
  const { processInfo } = await /** @type {any} */ (cdp).send('SystemInfo.getProcessInfo');
  let kb = 0;
  for (const { type, id } of processInfo) {
    if (type !== 'renderer') continue;
    const status = readFileSync(`/proc/${id}/status`, 'utf8');
    kb += Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] ?? 0);
  }
  return kb / 1024;
};

try {
  const page = await context.newPage();
  page.setDefaultTimeout(0);
  await page.goto(new URL('tools/bench/export-bench.html', base).href, { waitUntil: 'load' });
  await page.waitForFunction(() => 'exportBench' in window);

  /** @type {Array<{ s: number, mb: number }>} */
  const rss = [];
  const started = Date.now();
  const timer = setInterval(async () => {
    rss.push({ s: (Date.now() - started) / 1000, mb: await rendererMb().catch(() => NaN) });
  }, 1000);
  const result = await page.evaluate(options => window.exportBench(options), { minutes, stems });
  clearInterval(timer);

  const speed = ms => `${(result.seconds / (ms / 1000)).toFixed(0)}×`;
  /** Memory at a step's start and end, and the most it reached */
  const over = samples => {
    const values = samples.map(sample => sample.mb).filter(Number.isFinite);
    return values.length
      ? `${values[0].toFixed(0)} → ${values.at(-1).toFixed(0)} MB (most ${Math.max(...values).toFixed(0)})`
      : '—';
  };
  // The renderer's memory over each step, by when the steps ran
  const steps = [
    ['render alone', 0, result.render.ms],
    ['mix', result.render.ms, result.mix.ms],
    [`${result.stems.files} stems`, result.render.ms + result.mix.ms, result.stems.ms]
  ];
  const end = rss.at(-1)?.s ?? 0;
  const total = steps.reduce((sum, [, , ms]) => sum + ms, 0) / 1000;
  const lead = end - total;

  console.log(
    `\nMachine: ${os.cpus()[0].model}, ${os.cpus().length} threads; ${context.browser()?.version() ?? 'Chromium'}`
  );
  console.log(`A song of ${minutes} min, ${stems} buses (Streaming: 24-bit, 48 kHz)\n`);
  console.log('| Step | Time | Speed | Renderer memory: start → end | Page JS heap: start → end |');
  console.log('|---|---|---|---|---|');
  for (const [name, from, ms] of steps) {
    const own = rss.filter(
      sample => sample.s >= lead + from / 1000 && sample.s <= lead + (from + ms) / 1000
    );
    const heap =
      name === 'render alone'
        ? result.render.heap
        : name === 'mix'
          ? result.mix.heap
          : result.stems.heap;
    console.log(
      `| ${name} | ${(ms / 1000).toFixed(1)} s | ${speed(ms)} | ${over(own)} | ${over(heap)} |`
    );
  }
  console.log(`\nStems written: ${(result.stems.bytes / 1e9).toFixed(2)} GB`);
} finally {
  await context.close();
  rmSync(profile, { recursive: true, force: true });
}
