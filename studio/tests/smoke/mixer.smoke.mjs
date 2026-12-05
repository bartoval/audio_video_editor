/**
 * The built app plays and exports through the WASM mixer (ADR 016): the engine starts the
 * mixer's worklet and a clip is heard; the export, the module in a worker, writes a WAV. In
 * development the worklet's and the workers' imports resolve whatever the bundling; only the
 * build shows one that cannot load.
 */
import { expect, test } from '@playwright/test';

const RATE = 48000;

/** Two seconds of a stereo 440 Hz tone, a 16-bit WAV */
function toneWav() {
  const frames = 2 * RATE;
  const wav = Buffer.alloc(44 + frames * 4);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + frames * 4, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(RATE, 24);
  wav.writeUInt32LE(RATE * 4, 28);
  wav.writeUInt16LE(4, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(frames * 4, 40);
  for (let frame = 0; frame < frames; frame++) {
    const value = Math.round(0.4 * 32767 * Math.sin((2 * Math.PI * 440 * frame) / RATE));
    wav.writeInt16LE(value, 44 + frame * 4);
    wav.writeInt16LE(value, 46 + frame * 4);
  }
  return wav;
}

test('the build plays a clip through the mixer, and exports it', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.text().includes('mixer')) errors.push(message.text());
  });

  // Before the app's code: the worklets made, and what reaches the speakers
  await page.addInitScript(() => {
    window.__worklets = [];
    const Worklet = window.AudioWorkletNode;
    window.AudioWorkletNode = class extends Worklet {
      constructor(context, name, options) {
        super(context, name, options);
        window.__worklets.push(name);
      }
    };
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (target, ...rest) {
      const result = connect.call(this, target, ...rest);
      // The speakers only: an offline render's nodes cannot reach a live context's analyser
      const live = target instanceof AudioDestinationNode && target.context instanceof AudioContext;
      if (live && this !== window.__analyser) {
        window.__analyser ??= target.context.createAnalyser();
        connect.call(this, window.__analyser);
      }
      return result;
    };
    window.__peak = () => {
      if (!window.__analyser) return 0;
      const samples = new Float32Array(window.__analyser.fftSize);
      window.__analyser.getFloatTimeDomainData(samples);
      return samples.reduce((peak, value) => Math.max(peak, Math.abs(value)), 0);
    };
  });

  await page.goto('/');
  await page.waitForSelector('dialog.new-project-dialog[open]');
  await page.click('.project-kind:has(input[value="music"])');
  await page.click('.new-project-dialog .button--primary');
  await page.waitForURL(/\/[0-9a-f-]{36}$/);

  await page
    .locator('.studio-library input[type="file"][multiple]')
    .setInputFiles({ name: 'tone.wav', mimeType: 'audio/wav', buffer: toneWav() });
  await page.waitForSelector('.library-select-all', { state: 'visible', timeout: 30_000 });
  await page.click('.library-select-all');
  await page.click('.library-add-to-timeline');
  await page.waitForSelector('.tracks .track-content');

  await page.keyboard.press('Space');
  await expect
    .poll(() => page.evaluate(() => window.__peak()), { timeout: 10_000 })
    .toBeGreaterThan(0.1);

  expect(await page.evaluate(() => window.__worklets)).toContain('studio-mixer');

  // The export: the timeline's length as a 16-bit stereo WAV, played in the preview
  await page.keyboard.press('Space');
  await page.click('[data-action="preview"]');
  const audio = page.locator('.preview-audio');
  await expect(audio).toBeVisible({ timeout: 30_000 });
  const controlsHeight = await audio.evaluate(element => {
    const style = getComputedStyle(element);
    return element.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
  });
  expect(controlsHeight).toBeGreaterThan(0);
  const bytes = await audio.evaluate(async element =>
    (await fetch(element.src)).blob().then(b => b.size)
  );
  expect(bytes).toBeGreaterThanOrEqual(44 + 2 * RATE * 4);
  expect(errors).toEqual([]);
});
