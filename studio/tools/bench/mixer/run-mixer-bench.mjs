#!/usr/bin/env node
/**
 * Part B of the spike: the WASM mixer over the audio engine benchmark's profiles, each run in a
 * fresh browser (Chrome canary by default, the one docs/bench/audio-engine.md used).
 *
 *   npx vite --port 8091         (in studio/, another terminal: serves the page, cross-origin isolated)
 *   node tools/bench/mixer/run-mixer-bench.mjs --modes offline,realtime,producer
 *   node tools/bench/mixer/run-mixer-bench.mjs --modes realtime,producer --headed   (real output, at a
 *                                  low level: 320 clips summed would be loud)
 *
 * Options: --sizes 20,40,80,160,320 (worst: sources × 4 stems), --seconds 240, --spread 40
 * (sources of 30 s, 8 at once; 0: none), --eq on,off, --play 60. Env: DSP_URL, CHROME_PATH.
 */
import os from 'node:os';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';

const { values } = parseArgs({
  options: {
    modes: { type: 'string', default: 'offline,realtime,producer' },
    sizes: { type: 'string', default: '5,10,20,40,80' },
    seconds: { type: 'string', default: '240' },
    spread: { type: 'string', default: '40' },
    eq: { type: 'string', default: 'on,off' },
    play: { type: 'string', default: '60' },
    headed: { type: 'boolean', default: false }
  }
});
const url = new URL(
  'tools/bench/mixer/mixer-bench.html',
  process.env.DSP_URL ?? 'http://127.0.0.1:8091/'
);
const executablePath = process.env.CHROME_PATH ?? '/usr/bin/google-chrome-canary';
const eqs = values.eq.split(',').map(value => value === 'on');
const seconds = Number(values.seconds);
const playSeconds = Number(values.play);
const BLOCK_US = (128 / 48000) * 1e6;

const layouts = [
  ...values.sizes
    .split(',')
    .filter(Boolean)
    .map(size => ({
      options: { profile: 'worst', sources: Number(size), seconds },
      clips: Number(size) * 4,
      from: 0
    })),
  ...(Number(values.spread)
    ? [
        {
          options: { profile: 'spread', sources: Number(values.spread), seconds: 30, overlap: 8 },
          clips: Number(values.spread),
          from: 30
        }
      ]
    : [])
];
const runs = values.modes
  .split(',')
  .flatMap(mode =>
    layouts.flatMap(layout =>
      eqs.map(eq => ({ mode, ...layout, options: { ...layout.options, eq } }))
    )
  );

const name = run =>
  `${run.mode} ${run.options.profile} ${run.clips}${run.options.eq ? '' : ' no EQ'}`;
let version = '';
const rows = [];

for (const run of runs) {
  const browser = await chromium.launch({
    executablePath,
    headless: !values.headed,
    args: ['--autoplay-policy=no-user-gesture-required']
  });
  version = browser.version();
  const page = await browser.newPage();
  page.setDefaultTimeout(0);
  page.on('pageerror', error => console.log(`  page error: ${error.message}`));
  page.on(
    'console',
    message => message.type() === 'error' && console.log(`  console: ${message.text()}`)
  );
  console.log(`${name(run)}: running…`);
  try {
    await page.goto(url.href, { waitUntil: 'load' });
    await page.waitForFunction(() => 'offlineBench' in window);
    const result =
      run.mode === 'offline'
        ? await page.evaluate(options => window.offlineBench(options), run.options)
        : await page.evaluate(arg => window.realtimeBench(arg), {
            options: run.options,
            playSeconds,
            from: run.from,
            producer: run.mode === 'producer',
            outputGain: values.headed ? 0.02 : 1
          });
    rows.push({ run, result });
    console.log(`  ${JSON.stringify(result)}`);
  } catch (error) {
    rows.push({ run, failed: error.message.split('\n')[0] });
    console.log(`  failed: ${error.message}`);
  } finally {
    await browser.close();
  }
}

console.log(
  `\nMachine: ${os.cpus()[0].model}, ${os.cpus().length} threads; ${version}${values.headed ? ', headed' : ', headless'}\n`
);
const offline = rows.filter(row => row.run.mode === 'offline');
if (offline.length) {
  console.log(
    '| Profile | EQ | Clips | Length | µs per clip per block | µs per block | × real time | Underruns |'
  );
  console.log('|---|---|---|---|---|---|---|---|');
  for (const { run, result, failed } of offline) {
    if (failed) {
      console.log(
        `| ${run.options.profile} | ${run.options.eq ? 'yes' : 'no'} | ${run.clips} | failed: ${failed} |||||`
      );
      continue;
    }
    const perBlock = (result.ms * 1000) / result.blocks;
    const perClip = (result.ms * 1000) / result.voiceBlocks;
    console.log(
      `| ${run.options.profile} | ${run.options.eq ? 'yes' : 'no'} | ${result.clips} | ${Math.round(result.length)} s | ${perClip.toFixed(2)} | ${perBlock.toFixed(1)} | ${(BLOCK_US / perBlock).toFixed(1)}× | ${result.underruns} |`
    );
  }
}
const live = rows.filter(row => row.run.mode !== 'offline');
if (live.length) {
  console.log(
    '\n| Mode | Profile | EQ | Clips | Late seconds | Audio behind | Busy (mean) | Busy (worst second) | Worst block | Underruns | Producer ms/s |'
  );
  console.log('|---|---|---|---|---|---|---|---|---|---|---|');
  for (const { run, result, failed } of live) {
    if (failed) {
      console.log(
        `| ${run.mode} | ${run.options.profile} | ${run.options.eq ? 'yes' : 'no'} | ${run.clips} | failed: ${failed} |||||||`
      );
      continue;
    }
    console.log(
      `| ${run.mode} | ${run.options.profile} | ${run.options.eq ? 'yes' : 'no'} | ${run.clips} | ${result.lateSeconds} of ${result.measuredSeconds} | ${Math.round(result.behindMs)} ms | ${(result.busyShare * 100).toFixed(1)}% | ${(result.busyShareWorst * 100).toFixed(1)}% | ${result.worstBlockMs.toFixed(2)} ms | ${result.underruns} | ${result.producerMsPerSecond == null ? '—' : result.producerMsPerSecond.toFixed(1)} |`
    );
  }
}
