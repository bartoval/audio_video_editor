/**
 * The rings under random use (ADR 016, stage 3), seeded: sequences of play, pause, seek, loops
 * turned on, moved and off, clips added, moved, trimmed, given another source, muted and removed,
 * auditions, with a simulated reader of random latency that sometimes stalls (rig.js).
 * In every block: no poison in the output; the reference's bits wherever nothing was starved;
 * no generation goes back. After each sequence: every ring is free again.
 *
 * RINGS_SEQUENCES sets how many run (2000 by default) and RINGS_SEED the first one; a failure
 * names its seed. What ran is written to dsp/build/rings-random.json.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createRig } from './rig.js';
import { runSequence } from './sequences.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const module = new WebAssembly.Module(
  readFileSync(path.join(here, '..', '..', 'src', 'lib', 'audio', 'mixer', 'mixer.wasm'))
);
const SEQUENCES = Number(process.env.RINGS_SEQUENCES ?? 2000);

describe('rings under random use', () => {
  it(`keeps its invariants over ${SEQUENCES} seeded sequences`, { timeout: 600000 }, async () => {
    const rig = createRig(module);
    for (let seed = Number(process.env.RINGS_SEED ?? 1); seed <= SEQUENCES; seed++) {
      const log = [];
      try {
        await runSequence(rig, seed, log);
      } catch (error) {
        throw new Error(`Seed ${seed}, after ${log.join(', ')}: ${error.message}`, {
          cause: error
        });
      }
    }

    const { blocks, compared, starved, requests, reads, dropped } = rig.stats;
    // What ran: blocks, those equal to the reference bit for bit, those with starved frames
    mkdirSync(path.join(here, '..', 'build'), { recursive: true });
    writeFileSync(
      path.join(here, '..', 'build', 'rings-random.json'),
      JSON.stringify({ sequences: SEQUENCES, ...rig.stats }, null, 2)
    );
    // Most of what played was not starved, so it was compared; and starvation did happen
    expect(compared / blocks).toBeGreaterThan(0.5);
    expect(starved).toBeGreaterThan(0);
    expect(dropped).toBeGreaterThan(0);
  });
});
