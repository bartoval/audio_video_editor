/**
 * Visual regression scenarios: deterministic states of the real app.
 * See playwright.config.mjs for how to run them.
 */
import { expect, test } from '@playwright/test';
import { media } from './media.mjs';

const SETTLE_MS = 500;
// No motion, and no space-used figure in the footer: it changes from run to run
const NO_MOTION =
  '*,*::before,*::after{transition:none!important;animation:none!important;caret-color:transparent!important}' +
  '.storage-status{visibility:hidden!important}';

async function waitForApp(page) {
  // The initial loader removes itself at the end of its animation: wait before freezing motion
  await page
    .waitForSelector('#initial-loader', { state: 'detached', timeout: 15000 })
    .catch(() => {});
  await page.waitForTimeout(800);
  await page.addStyleTag({ content: NO_MOTION });
}

/**
 * The first launch asks what the project is for: `kind` answers, then its layout opens.
 * Without a kind the page stays on that question.
 * @param {import('@playwright/test').Page} page
 * @param {'music' | 'video' | null} kind
 */
async function openApp(page, kind) {
  page.on('pageerror', error => console.warn(`  page error: ${error.message}`));
  await page.goto('/', { waitUntil: 'networkidle' });
  await page.waitForSelector('dialog.new-project-dialog[open]');
  if (!kind) return waitForApp(page);

  await page.click(`.project-kind:has(input[value="${kind}"])`);
  await page.click('.new-project-dialog .button--primary');
  await page.waitForURL(/\/[0-9a-f-]{36}$/);
  await waitForApp(page);
}

async function addAudio(page) {
  await page.locator('.studio-library input[type="file"][multiple]').setInputFiles(media.audio);
  await page.waitForSelector('.library-select-all', { state: 'visible', timeout: 30000 });
  await page.waitForTimeout(1500);
  await page.click('.library-select-all');
  await page.click('.library-add-to-timeline');
  await page.waitForSelector('.tracks .track-content', { timeout: 30000 });
  await page.waitForTimeout(2500);
}

async function addMedia(page) {
  const inputs = await page.$$('input[type=file]');
  await inputs[0].setInputFiles(media.video);
  await page.waitForSelector('.studio.has-video', { timeout: 60000 });
  await page.waitForTimeout(3000);
  await inputs[1].setInputFiles(media.audio);
  await page.waitForSelector('.library-select-all', { state: 'visible', timeout: 30000 });
  await page.waitForTimeout(1500);
  await page.click('.library-select-all');
  await page.click('.library-add-to-timeline');
  await page.waitForSelector('.tracks .track-content', { timeout: 30000 });
  await page.waitForTimeout(2500);
}

async function selectFirstClip(page) {
  const box = await (await page.$('.tracks .track-content')).boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.3);
  await page.waitForTimeout(SETTLE_MS);
}

async function parkMouse(page) {
  await page.mouse.move(2, 2);
  await page.waitForTimeout(SETTLE_MS);
}

async function clipWithTool(page, tool) {
  await addMedia(page);
  await selectFirstClip(page);
  await page.click(`.timeline-dock button[data-tool="${tool}"]`);
  await parkMouse(page);
}

const DESKTOP = { width: 1440, height: 900 };
const LAPTOP = { width: 1280, height: 720 };
// A narrow window: the side column keeps its width, the timeline takes what is left
const NARROW = { width: 1000, height: 900 };

const scenarios = [
  { name: 'new-project-1440', viewport: DESKTOP, kind: null, run: parkMouse },
  { name: 'music-empty-1440', viewport: DESKTOP, kind: 'music', run: parkMouse },
  {
    name: 'music-clip-1440',
    viewport: DESKTOP,
    kind: 'music',
    run: async page => {
      await addAudio(page);
      await selectFirstClip(page);
      await parkMouse(page);
    }
  },
  { name: 'empty-1440', viewport: DESKTOP, run: parkMouse },
  {
    name: 'media-1440',
    viewport: DESKTOP,
    run: async page => {
      await addMedia(page);
      await parkMouse(page);
    }
  },
  {
    name: 'clip-selected-1440',
    viewport: DESKTOP,
    run: async page => {
      await addMedia(page);
      await selectFirstClip(page);
      await parkMouse(page);
    }
  },
  { name: 'cut-tool-1440', viewport: DESKTOP, run: page => clipWithTool(page, 'cut') },
  {
    name: 'clip-selected-1280x720',
    viewport: LAPTOP,
    run: async page => {
      await addMedia(page);
      await selectFirstClip(page);
      await parkMouse(page);
    }
  },
  {
    name: 'media-1000',
    viewport: NARROW,
    run: async page => {
      await addMedia(page);
      await parkMouse(page);
    }
  },
  {
    name: 'dialog-1440',
    viewport: DESKTOP,
    run: async page => {
      await page.click('.studio-header [data-action="add"]');
      await page.waitForSelector('dialog[open]');
      await parkMouse(page);
    }
  }
];

for (const scenario of scenarios) {
  test(scenario.name, async ({ page }) => {
    await page.setViewportSize(scenario.viewport);
    await openApp(page, scenario.kind === undefined ? 'video' : scenario.kind);
    await scenario.run(page);
    await expect(page).toHaveScreenshot(`${scenario.name}.png`);
  });
}
