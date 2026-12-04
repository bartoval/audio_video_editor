/**
 * Clicks at clip edges (ADR 015): clips that start and end away from a zero crossing, without
 * fades, recorded at the engine's master while they play. A step between two samples larger than
 * the signal's own steepest slope is a click; each is reported with where it falls and how high it
 * is, in .visual/measures/edge-clicks.json. A measure only: whether to add micro-fades is decided
 * from it.
 */
import { describe, it, expect } from 'vitest';
import { commands, userEvent } from 'vitest/browser';
import { createClip } from '../../src/project';
import { PROJECT_VERSION } from '../../src/project/model';
import { mix } from '../../src/project/mix';
import { createEngine, PROJECT_RATE } from '../../src/lib/audio/engine';

const RATE = PROJECT_RATE;
const HZ = 440;
const LEVEL = 0.3;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

const sine = new AudioBuffer({ length: 3 * RATE, numberOfChannels: 1, sampleRate: RATE });
sine.getChannelData(0).forEach((_, index, data) => {
  data[index] = LEVEL * Math.sin((2 * Math.PI * HZ * index) / RATE);
});
const engine = createEngine({ loader: { loadFromCache: async () => sine } });

/** A quarter of a cycle in: the sine's peak */
const PEAK = 1 / (4 * HZ);

describe('clicks at clip edges', () => {
  it('measures the step at the start and the end of clips cut at a peak', async () => {
    const project = {
      version: PROJECT_VERSION,
      video: null,
      bpm: 120,
      rows: [{ id: 'r' }],
      clips: {
        a: createClip({
          id: 'a',
          rowId: 'r',
          audioId: 'sine.wav',
          start: 0.25,
          source: { start: PEAK, end: PEAK + 0.5 }
        })
      },
      markers: []
    };
    // A click: the browser lets the audio context run only after a gesture
    await userEvent.click(document.body);
    engine.setMix(mix(project));
    await wait(200);

    const capture = engine.tap('master', 'capture');
    await capture.start();
    engine.play(0);
    await wait(1200);
    const recording = await capture.stop();
    engine.pause(0);

    // The steepest a sine of this level and pitch goes, sample to sample; louder steps are clicks
    const slope = LEVEL * 2 * Math.sin((Math.PI * HZ) / RATE);
    const clicks = [];
    let previous = 0;
    recording.blocks.forEach((block, blockIndex) => {
      const left = block.channels[0] ?? new Float32Array(128);
      left.forEach((value, index) => {
        const step = Math.abs(value - previous);
        if (step > slope * 1.5) {
          const frame = recording.timelineFrame + blockIndex * 128 + index;
          clicks.push({ at: frame / RATE, stepDb: 20 * Math.log10(step), overSlope: step / slope });
        }
        previous = value;
      });
    });

    await commands.writeFile('.visual/measures/edge-clicks.json', JSON.stringify(clicks, null, 2));
    // One at the start, one at the end: where the clip is cut
    expect(clicks.map(click => Math.round(click.at * 100) / 100)).toEqual([0.25, 0.75]);
  });
});
