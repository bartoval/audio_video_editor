/**
 * Transport declick (ADR 015): playback started in the middle of a clip, then paused, recorded at
 * the engine's master. A step between two samples larger than the signal's own steepest slope is
 * a click. The start must fade in and the pause fade out (4 ms each): no step at either. The
 * numbers go to .visual/measures/transport-declick.json.
 */
import { describe, it, expect } from 'vitest';
import { commands, userEvent } from 'vitest/browser';
import { createClip } from '../../src/project';
import { PROJECT_VERSION } from '../../src/project/model';
import { mix } from '../../src/project/mix';
import { createEngine, PROJECT_RATE } from '../../src/lib/audio/engine';
import BufferLoader from '../../src/services/local/BufferLoader';
import { storeLibrary } from './conformedLibrary';

const RATE = PROJECT_RATE;
const HZ = 440;
const LEVEL = 0.3;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

const sine = new AudioBuffer({ length: 4 * RATE, numberOfChannels: 1, sampleRate: RATE });
sine.getChannelData(0).forEach((_, index, data) => {
  data[index] = LEVEL * Math.sin((2 * Math.PI * HZ * index) / RATE);
});
const engine = createEngine({ loader: new BufferLoader() });
/** The sine as a library audio of this device: the mixer reads it from its conformed file */
const stored = storeLibrary('transport-declick', { 'sine.wav': sine });

/** Steps steeper than the sine's own slope in a recording, with their timeline time */
const stepsIn = recording => {
  const slope = LEVEL * 2 * Math.sin((Math.PI * HZ) / RATE);
  const steps = [];
  let previous = 0;
  const first = recording.blocks[0]?.frame ?? 0;
  recording.blocks.forEach(block => {
    const left = block.channels[0] ?? new Float32Array(128);
    left.forEach((value, index) => {
      const step = Math.abs(value - previous);
      if (step > slope * 1.5) {
        // Where its frame says, should the audio thread have skipped a block
        const frame = recording.timelineFrame + block.frame - first + index;
        steps.push({ at: frame / RATE, stepDb: 20 * Math.log10(step), overSlope: step / slope });
      }
      previous = value;
    });
  });
  return steps;
};

describe('transport declick', () => {
  it('fades in a start inside a clip and fades out a pause: no step at either', async () => {
    await userEvent.click(document.body);
    await stored;
    engine.setMix(
      mix({
        version: PROJECT_VERSION,
        video: null,
        bpm: 120,
        rows: [{ id: 'r' }],
        clips: {
          a: createClip({ id: 'a', rowId: 'r', audioId: 'sine.wav', source: { start: 0, end: 4 } })
        },
        markers: [],
        edgeFades: true
      })
    );
    await wait(200);

    const capture = engine.tap('master', 'capture');
    await capture.start();
    // Inside the clip, at a peak of the sine: the start jumps from silence to a full sample
    engine.play(1 + 1 / (4 * HZ));
    await wait(600);
    engine.pause(1.5);
    await wait(200);
    const steps = stepsIn(await capture.stop());

    await commands.writeFile(
      '.visual/measures/transport-declick.json',
      JSON.stringify(steps, null, 2)
    );
    expect(steps).toEqual([]);
  });
});
