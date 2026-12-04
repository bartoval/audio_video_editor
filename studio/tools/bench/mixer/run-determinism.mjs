#!/usr/bin/env node
/**
 * Part A.2 of the spike: the fixture rendered by the WASM mixer in Chromium, Firefox and WebKit
 * (Playwright's builds), hashed, against the hashes Node wrote (dsp/build/hashes-node.json, from
 * the dsp tests). The page is served by Vite on DSP_URL (default http://127.0.0.1:8091/);
 * CHROMIUM_PATH: a Chromium binary when Playwright's own revision is not installed.
 */
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { chromium, firefox, webkit } from 'playwright';

const base = process.env.DSP_URL ?? 'http://127.0.0.1:8091/';
const node = JSON.parse(
  readFileSync(new URL('../../../dsp/build/hashes-node.json', import.meta.url), 'utf8')
);
const results = { Node: { ...node, userAgent: process.version } };

for (const [name, type] of [
  ['Chromium', chromium],
  ['Firefox', firefox],
  ['WebKit', webkit]
]) {
  try {
    const browser = await type.launch(
      type === chromium && process.env.CHROMIUM_PATH
        ? { executablePath: process.env.CHROMIUM_PATH }
        : {}
    );
    const page = await browser.newPage();
    await page.goto(new URL('tools/bench/mixer/determinism.html', base).href);
    await page.waitForFunction(() => 'fixtureHashes' in window);
    results[`${name} ${browser.version()}`] = await page.evaluate(() => window.fixtureHashes());
    await browser.close();
  } catch (error) {
    results[name] = { error: error.message.split('\n').slice(0, 6).join(' ') };
  }
}

console.log(JSON.stringify(results, null, 2));
const keys = Object.keys(node);
for (const [name, result] of Object.entries(results)) {
  if (result.error) {
    console.log(`${name}: could not run (${result.error})`);
    continue;
  }
  const same = keys.every(key => result[key] === node[key]);
  console.log(`${name}: ${same ? 'identical to Node' : 'DIFFERENT from Node'}`);
}
