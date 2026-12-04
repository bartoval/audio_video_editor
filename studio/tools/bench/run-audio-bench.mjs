#!/usr/bin/env node
/**
 * Audio engine benchmark (ADR 015), through tools/bench/audio-engine.html. Every clip has a
 * 4-band EQ. Two profiles, each run in a fresh browser:
 *
 * - worst:  for each N, N sources × 4 stems, all playing from start to end;
 * - spread: a realistic arrangement, 40 sources one after the other, at most 8 at once.
 *
 * Each with the EQ (4 bands with real gain) and without any (--eq on,off), to tell the filters'
 * cost from the fixed cost of a clip's nodes. Through the native engine, or the WASM mixer with
 * --engine mixer (ADR 016).
 *
 * Each run loads, plays (60 s) and exports; prints a Markdown table for
 * docs/bench/audio-engine.md. Manual, not in CI.
 *
 *   npm run dev                    (another terminal: the page is served by Vite on :8081)
 *   npm run bench:audio            both profiles: sizes 5,10,20,40,80 of 240 s; spread 40 × 30 s
 *   npm run bench:audio -- --profiles spread --play 20
 *   npm run bench:audio -- --sizes 5,10 --seconds 60 --play 10 --max-gb 4
 *   npm run bench:audio -- --engine mixer --sizes 5
 *
 * Runs whose audio would pass --max-gb (default 8) are not run: they would exhaust the machine's
 * memory. The mixer holds the decoded audio three times while it exports (decoded, its copy, the
 * export's copy) and cannot hold more than 4 GiB of it (wasm32): until its sources stream
 * (stage 3), larger runs are not run. Env: BENCH_URL (default http://127.0.0.1:8081/), CHROMIUM_PATH (a browser
 * binary, e.g. /usr/bin/google-chrome; default: Playwright's Chromium).
 */
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';

const { values } = parseArgs({
  options: {
    profiles: { type: 'string', default: 'worst,spread' },
    sizes: { type: 'string', default: '5,10,20,40,80' },
    seconds: { type: 'string', default: '240' },
    'spread-sources': { type: 'string', default: '40' },
    'spread-seconds': { type: 'string', default: '30' },
    overlap: { type: 'string', default: '8' },
    eq: { type: 'string', default: 'on,off' },
    play: { type: 'string', default: '60' },
    engine: { type: 'string', default: 'native' },
    'max-gb': { type: 'string', default: '8' }
  }
});
if (!['native', 'mixer'].includes(values.engine)) throw new Error('--engine: native or mixer');
const mixer = values.engine === 'mixer';
const profiles = values.profiles.split(',');
const eqs = values.eq.split(',').map(value => value === 'on');
const playSeconds = Number(values.play);
const maxBytes = Number(values['max-gb']) * 1e9;
const url = new URL(
  'tools/bench/audio-engine.html',
  process.env.BENCH_URL ?? 'http://127.0.0.1:8081/'
);

/** The runs: what to load, and where playback starts; each with the EQ, then without */
const layouts = [
  ...(profiles.includes('worst')
    ? values.sizes.split(',').map(size => ({
        load: { profile: 'worst', sources: Number(size), seconds: Number(values.seconds) },
        clips: Number(size) * 4,
        from: 0
      }))
    : []),
  ...(profiles.includes('spread')
    ? [
        {
          load: {
            profile: 'spread',
            sources: Number(values['spread-sources']),
            seconds: Number(values['spread-seconds']),
            overlap: Number(values.overlap)
          },
          clips: Number(values['spread-sources']),
          // Once the first clip is over, as many play as ever will
          from: Number(values['spread-seconds'])
        }
      ]
    : [])
];
const runs = layouts.flatMap(layout =>
  eqs.map(eq => ({ ...layout, load: { ...layout.load, eq, engine: values.engine } }))
);

/** Decoded stereo float32 at 48 kHz */
const decodedBytes = run => run.clips * run.load.seconds * 48000 * 2 * 4;
/** What the machine holds of it at most */
const heldBytes = run => decodedBytes(run) * (mixer ? 3 : 1);
/** The mixer's memory, wasm32 */
const MIXER_MAX = 4 * 2 ** 30;
const gb = bytes => (bytes == null ? 'n/a' : `${(bytes / 1e9).toFixed(2)} GB`);
const ms = value => (value == null ? 'n/a' : `${Math.round(value)} ms`);
const s = value => (value == null ? 'n/a' : `${(value / 1000).toFixed(1)} s`);
const name = run => `${run.load.profile} ${run.clips}${run.load.eq ? '' : ' no EQ'}`;

/** A readable /proc file, or '' (a process may end while it is read) */
const proc = path => {
  try {
    return readFileSync(`/proc/${path}`, 'utf8');
  } catch {
    return '';
  }
};

/**
 * Memory of the browser launched with this mark and of every process it started: their
 * proportional set size (shared pages split among the processes sharing them), bytes. Linux.
 * @param {string} mark
 */
const browserMemory = mark => {
  const pids = readdirSync('/proc').filter(name => /^\d+$/.test(name));
  const parent = new Map(pids.map(pid => [pid, proc(`${pid}/stat`).split(') ')[1]?.split(' ')[1]]));
  const root = pids.find(pid => proc(`${pid}/cmdline`).includes(mark));
  if (!root) return null;
  const inTree = pid => pid === root || (parent.has(pid) && pid !== '1' && inTree(parent.get(pid)));
  const kb = pids
    .filter(inTree)
    .map(pid => Number(proc(`${pid}/smaps_rollup`).match(/^Pss:\s+(\d+) kB/m)?.[1] ?? 0))
    .reduce((sum, value) => sum + value, 0);
  return kb * 1024;
};

/** Each browser carries a mark of its own on its command line, to find its processes */
const launch = mark =>
  chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: ['--autoplay-policy=no-user-gesture-required', `--bench-run=${mark}`]
  });

const rows = [];
let browserVersion = '';

for (const run of runs) {
  if (mixer && decodedBytes(run) > MIXER_MAX) {
    rows.push({
      run,
      skipped: `not run: ${gb(decodedBytes(run))} decoded, past the mixer's 4 GiB`
    });
    console.log(`${name(run)}: skipped (past the mixer's 4 GiB)`);
    continue;
  }
  if (heldBytes(run) > maxBytes) {
    rows.push({ run, skipped: `not run: needs ${gb(heldBytes(run))} of memory` });
    console.log(`${name(run)}: skipped (${gb(heldBytes(run))} > --max-gb)`);
    continue;
  }

  const mark = randomUUID();
  const browser = await launch(mark);
  browserVersion = browser.version();
  const page = await browser.newPage();
  page.setDefaultTimeout(0);
  console.log(`${name(run)}: running…`);

  try {
    await page.goto(url.href, { waitUntil: 'load' });
    await page.waitForFunction(() => 'loadBench' in window);
    const loaded = await page.evaluate(options => window.loadBench(options), run.load);
    const memory = browserMemory(mark);
    const played = await page.evaluate(options => window.playBench(options), {
      playSeconds,
      from: run.from
    });
    const exported = await page.evaluate(() => window.exportBench());
    const result = {
      ...loaded,
      browserMemoryBytes: memory,
      ...played,
      ...exported
    };
    rows.push({ run, result });
    console.log(JSON.stringify(result));
  } catch (error) {
    rows.push({ run, skipped: `failed: ${error.message.split('\n')[0]}` });
    console.log(`${name(run)}: failed: ${error.message}`);
  } finally {
    await browser.close();
  }
}

console.log(
  `\nMachine: ${os.cpus()[0].model}, ${os.cpus().length} threads, ${gb(os.totalmem())} RAM, ${os.type()} ${os.release()}`
);
console.log(`Browser: ${browserVersion}; ${values.engine} engine; ${playSeconds} s of playback\n`);
console.log(
  '| Profile | EQ | Clips | Length | Decoded audio | Browser memory | Load | Play to sound | Late seconds | Audio behind | Export (× real time) |'
);
console.log('|---|---|---|---|---|---|---|---|---|---|---|');
for (const { run, result, skipped } of rows) {
  if (skipped) {
    console.log(
      `| ${run.load.profile} | ${run.load.eq ? 'yes' : 'no'} | ${run.clips} | | ${skipped} |||||||`
    );
    continue;
  }
  console.log(
    `| ${result.profile} | ${result.eq ? 'yes' : 'no'} | ${result.clips} | ${Math.round(result.length)} s | ${gb(result.decodedBytes)} | ${gb(result.browserMemoryBytes)} | ${s(result.loadMs)} | ${ms(result.firstSoundMs)} | ${result.lateSeconds} of ${result.measuredSeconds} | ${ms(result.behindMs)} | ${s(result.exportMs)} (${(result.length / (result.exportMs / 1000)).toFixed(1)}×) |`
  );
}
