/**
 * The WASM mixer's goldens (ADR 016): each fixture rendered by the module's export, each clip
 * alone and the whole mix, kept as a snapshot of its samples. The module uses IEEE operations
 * only, so every browser gives the same bytes: Chromium records them and the suite also runs this
 * file in Firefox, against the same snapshot.
 *
 * Until stage 4 the native engine keeps its own goldens (MixGoldens), and the two are checked
 * against each other: within 1e-6 where no fade is under way, 1e-3 inside fades (formula against
 * sampled curves). With an EQ:
 * - outside fades, 1e-5: Chromium's BiquadFilterNode loses precision on low cuts (a 120 Hz
 *   high-pass is 7e-6 from the same filter in double precision, the module 3e-8);
 * - a fade counts until 50 ms after it, while the filters carry its difference on;
 * - after the clip ends the two are not compared: the module lets its filters ring (ADR 016),
 *   the native graph falls silent at its next render quantum.
 *
 * Record again only after listening to the change: `npm run test:integration -- -u`.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { mix } from '../../src/project/mix';
import { createEngine, PROJECT_RATE } from '../../src/lib/audio/engine';
import { FIXTURES, LIBRARY, digest } from './goldenFixtures';
import { fadeFrames } from './referenceMixer';
import BufferLoader from '../../src/services/local/BufferLoader';
import { storeLibrary } from './conformedLibrary';

// The mixer reads the library's conformed files (its export runs in a worker, ADR 016); the
// native engine decodes from memory
const mixer = createEngine({ loader: new BufferLoader() });
const native = createEngine({
  loader: { loadFromCache: async id => LIBRARY[id] ?? null },
  native: true
});

beforeAll(() => storeLibrary('module-goldens', LIBRARY));

const END = 2.5;
/** How long an EQ carries a fade's difference on before it falls below 1e-6, s */
const SETTLE = 0.05;
const OUTSIDE = 0;
const FADE = 1;
const TAIL = 2;

/** An engine's export of a project, 2.5 s long */
const render = (engine, project) => engine.renderOffline(mix(project), { end: END });

describe('Module goldens', () => {
  for (const [name, fixture] of Object.entries(FIXTURES)) {
    it(`renders each clip of "${name}" and the whole mix as recorded`, async () => {
      const digests = {};
      for (const [id, clip] of Object.entries(fixture.clips)) {
        digests[id] = await digest(await render(mixer, { ...fixture, clips: { [id]: clip } }));
      }
      digests.mix = await digest(await render(mixer, fixture));

      expect(digests).toMatchSnapshot();
    });
  }
});

const hasEq = fixture => Object.values(fixture.clips).some(clip => !clip.muted && clip.eq?.on);

/** Each frame's region: outside fades, in a fade (with its settling through an EQ), in a tail */
const regions = fixture => {
  const marks = fadeFrames(fixture, LIBRARY, { to: END, sampleRate: PROJECT_RATE });
  const equalized = Object.values(fixture.clips).filter(clip => !clip.muted && clip.eq?.on);
  if (!equalized.length) return marks;

  const settle = Math.round(SETTLE * PROJECT_RATE);
  for (let frame = marks.length - 1; frame > 0; frame--) {
    if (marks[frame - 1] === FADE && marks[frame] === OUTSIDE)
      marks.fill(FADE, frame, Math.min(frame + settle, marks.length));
  }
  for (const clip of equalized) {
    const length =
      Math.round(clip.source.end * PROJECT_RATE) - Math.round(clip.source.start * PROJECT_RATE);
    marks.fill(TAIL, Math.round(clip.start * PROJECT_RATE) + length);
  }
  return marks;
};

describe.runIf(/Chrome/.test(navigator.userAgent))('Module against the native engine', () => {
  for (const [name, fixture] of Object.entries(FIXTURES)) {
    it(`renders "${name}" as the native engine, within 1e-6 outside fades and 1e-3 inside`, async () => {
      const [module, graph] = [await render(mixer, fixture), await render(native, fixture)];
      const marks = regions(fixture);
      const largest = [0, 0, 0];
      for (let channel = 0; channel < 2; channel++) {
        const [a, b] = [module.getChannelData(channel), graph.getChannelData(channel)];
        for (let index = 0; index < a.length; index++) {
          const region = marks[index];
          largest[region] = Math.max(largest[region], Math.abs(a[index] - b[index]));
        }
      }

      expect(largest[OUTSIDE]).toBeLessThan(hasEq(fixture) ? 1e-5 : 1e-6);
      expect(largest[FADE]).toBeLessThan(1e-3);
    });
  }
});
