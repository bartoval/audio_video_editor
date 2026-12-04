/**
 * The WASM mixer's goldens (ADR 016): each fixture rendered by the module's export, each clip
 * alone and the whole mix, kept as a snapshot of its samples. The module uses IEEE operations
 * only, so every browser gives the same bytes: Chromium records them and the suite also runs this
 * file in Firefox, against the same snapshot. The loudness meters' readings too (ADR 024): the
 * fixtures measured offline, and the module's own fixture metered as Node and the native build
 * meter it (dsp/tests/mixer.test.js, the same file).
 *
 * Record again only after listening to the change: `npm run test:integration -- -u`.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { mix } from '../../src/project/mix';
import { createEngine } from '../../src/lib/audio/engine';
import { MixerLink, createInstance, createMemory } from '../../src/lib/audio/mixer/module';
import { FIXTURES, LIBRARY, digest } from './goldenFixtures';
import BufferLoader from '../../src/services/local/BufferLoader';
import { storeLibrary } from './conformedLibrary';

// The mixer reads the library's conformed files (its export runs in a worker, ADR 016)
const mixer = createEngine({ loader: new BufferLoader() });

beforeAll(() => storeLibrary('module-goldens', LIBRARY));

const END = 2.5;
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

describe('Module loudness', () => {
  for (const [name, fixture] of Object.entries(FIXTURES)) {
    it(`measures "${name}", the master and its first clip, as recorded`, async () => {
      const master = await mixer.measure(mix(fixture), { end: END });
      const clip = await mixer.measure(mix(fixture), { end: END, target: 'c0' });

      expect({ master, clip }).toMatchSnapshot();
    });
  }

  it("meters the module's fixture as Node and the native build do", async () => {
    const url = new URL('../../src/lib/audio/mixer/mixer.wasm', import.meta.url);
    const bytes = await (await fetch(url)).arrayBuffer();
    const fixtures = createInstance(bytes, createMemory(256 << 20));
    fixtures.exports.fx_render(0, 8);
    const { master, voice } = new MixerLink(fixtures.memory, fixtures.layout).meters();

    await expect(JSON.stringify({ master, voice }, null, 2) + '\n').toMatchFileSnapshot(
      '../../dsp/tests/__snapshots__/fixture-meters.json'
    );
  });
});
