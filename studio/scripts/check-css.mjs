#!/usr/bin/env node
/**
 * CSS ratchet: design-token debt may only go down.
 *
 * Counts, in every stylesheet under src/ except styles/tokens.css:
 *  - hardColors:     color literals (#hex, rgb()/hsl() with numeric arguments)
 *  - important:      `!important`
 *  - backdropFilter: `backdrop-filter`: glass blurs only floating boxes (ui/floating), with --glass-blur
 *  - deepSelectors:  selectors with 4+ classes/attributes/pseudo-classes, or an id
 *  - rawMotion:      times written in transition/animation declarations, not the motion tokens
 *  - rawFontSizes:   font sizes written in px, rem or em, not the type tokens
 *  - rawOpacity:     opacities written between 0 and 1, not the state tokens (--state-*)
 * and in components only (src/components), where the look comes from ui (ADR 025):
 *  - uiOverrides:    selectors that restyle a ui component by its classes (.button, .surface...)
 *  - rawSurfaces:    materials composed by hand (surface, glass or elevation tokens), not a
 *                    ui/surface role
 *
 * Fails when a count is above css-budget.json. When a count drops, it asks to
 * lower the budget so the gain is locked in. Run: npm run lint:css
 * Pass --update to write the current counts as the new budget.
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SRC = join(ROOT, 'src');
const BUDGET_FILE = join(ROOT, 'css-budget.json');
const TOKENS = join(SRC, 'styles', 'tokens.css');

const HINTS = {
  hardColors: 'use a semantic token from src/styles/tokens.css',
  important: 'put the rule in the right cascade layer (src/styles/index.css) instead',
  backdropFilter:
    'only floating boxes (ui/floating) are glass; use a --surface-* or --glass-* token',
  deepSelectors: 'layers decide precedence: use a short selector in the right layer',
  rawMotion: 'use the --motion-* tokens (ADR 020)',
  rawFontSizes: 'use a --type-* or --font-size-* token',
  rawOpacity: 'use --state-disabled or --state-off (ADR 025)',
  uiOverrides: 'pick a ui variant or size, or set the custom properties the ui component offers',
  rawSurfaces: 'give the element a ui/surface role (surface--window, --card, --well...)'
};

const COMPONENTS = join(SRC, 'components');

/** The classes of ui components, whose look belongs to ui */
const UI_CLASS =
  /\.(?:button|surface|switch|tabs|fader|slider|popover|dialog|floating|tooltip|menu|field|input|select|progress|disclosure|splitter)(?:--[\w-]+)?(?![\w-])/;

/** Class-level specificity of a selector (ids weigh like ten classes) */
const specificity = selector => {
  const withoutPseudoElements = selector.replace(/::[\w-]+/g, '');
  const classes =
    withoutPseudoElements.match(/\.[\w-]+|\[[^\]]*\]|:(?!not\b|is\b|where\b)[\w-]+/g) || [];
  const ids = selector.match(/#[\w-]+/g) || [];

  return classes.length + ids.length * 10;
};

const countDeepSelectors = css =>
  [...css.matchAll(/([^{}]+)\{/g)]
    .map(match => match[1].trim())
    .filter(prelude => !prelude.startsWith('@') && !/^(from|to|\d)/.test(prelude))
    .flatMap(prelude => prelude.split(','))
    .filter(selector => specificity(selector) >= 4).length;

const count = pattern => css => (css.match(pattern) || []).length;

/** Only stylesheets of components count */
const inComponents = measure => (css, file) => (file.startsWith(COMPONENTS) ? measure(css) : 0);

const selectorsOf = css =>
  [...css.matchAll(/([^{}]+)\{/g)]
    .map(match => match[1].trim())
    .filter(prelude => !prelude.startsWith('@') && !/^(from|to|\d)/.test(prelude))
    .flatMap(prelude => prelude.split(','));

/** Rules that only set custom properties use what the ui component offers: they do not count */
const countUiOverrides = css =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, , body]) => /(?:^|;)\s*(?!--)[\w-]+\s*:/.test(body))
    .flatMap(([, prelude]) => selectorsOf(`${prelude}{`))
    .filter(selector => UI_CLASS.test(selector)).length;

/** Times in transition and animation declarations (loops such as spinners keep theirs) */
const countRawMotion = css =>
  [...css.matchAll(/(?:transition|animation)[\w-]*\s*:([^;{}]*)/g)]
    .map(match => match[1])
    .reduce((total, value) => total + count(/(?<![\w.-])\d*\.?\d+m?s\b/g)(value), 0);

const METRICS = {
  hardColors: count(/#[0-9a-fA-F]{3,8}\b|(?:rgba?|hsla?)\(\s*[\d.]/g),
  important: count(/!important/g),
  backdropFilter: count(/backdrop-filter\s*:/g),
  deepSelectors: countDeepSelectors,
  rawMotion: countRawMotion,
  rawFontSizes: count(/font(?:-size)?\s*:[^;{}]*?(?<![\w-])\d*\.?\d+(?:px|rem|em)\b/g),
  rawOpacity: count(/(?<![\w-])opacity(?:\s*:\s*|\(\s*)0?\.\d+/g),
  uiOverrides: inComponents(countUiOverrides),
  rawSurfaces: inComponents(
    count(/var\(--(?:surface-(?:panel|menu|raised|inset|groove)|glass-[\w-]+|elevation-\d)\)/g)
  )
};

const listCss = dir =>
  readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);

    if (entry.isDirectory()) {
      return entry.name === '__tests__' ? [] : listCss(path);
    }

    return entry.name.endsWith('.css') ? [path] : [];
  });

const stripComments = css => css.replace(/\/\*[\s\S]*?\*\//g, '');

const totals = Object.fromEntries(Object.keys(METRICS).map(key => [key, 0]));
const perFile = [];

for (const file of listCss(SRC)) {
  if (file === TOKENS) {
    continue;
  }

  const css = stripComments(readFileSync(file, 'utf8'));
  const counts = Object.fromEntries(
    Object.entries(METRICS).map(([key, measure]) => [key, measure(css, file)])
  );

  Object.entries(counts).forEach(([key, value]) => (totals[key] += value));
  perFile.push({ file: relative(ROOT, file), ...counts });
}

if (process.argv.includes('--update')) {
  writeFileSync(BUDGET_FILE, JSON.stringify(totals, null, 2) + '\n');
  console.log('css-budget.json updated:', totals);
  process.exit(0);
}

const budget = JSON.parse(readFileSync(BUDGET_FILE, 'utf8'));
let failed = false;
let improved = false;

for (const [key, value] of Object.entries(totals)) {
  const limit = budget[key] ?? 0;

  if (value > limit) {
    failed = true;
    console.error(`✖ ${key}: ${value} (budget ${limit}): ${HINTS[key]}. Top files:`);
    perFile
      .filter(entry => entry[key] > 0)
      .sort((a, b) => b[key] - a[key])
      .slice(0, 5)
      .forEach(entry => console.error(`    ${entry.file}: ${entry[key]}`));
  } else if (value < limit) {
    improved = true;
    console.log(`✔ ${key}: ${value} (budget ${limit})`);
  } else {
    console.log(`✔ ${key}: ${value}`);
  }
}

if (improved && !failed) {
  console.log('Debt went down: run `npm run lint:css -- --update` to lock in the new budget.');
}

process.exit(failed ? 1 : 0);
