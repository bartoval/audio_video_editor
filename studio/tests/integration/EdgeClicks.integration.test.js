/**
 * Clicks at clip edges (ADR 015): clips that start and end away from a zero crossing, without
 * fades of their own, recorded at the engine's master while they play. A step between two samples
 * larger than the signal's own steepest slope is a click; each is reported with where it falls and
 * how high it is, in .visual/measures/edge-clicks.json. With the project's edge fades (4 ms, on by
 * default) there must be none; with them off the two cuts click.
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

const sine = new AudioBuffer({ length: 3 * RATE, numberOfChannels: 1, sampleRate: RATE });
sine.getChannelData(0).forEach((_, index, data) => {
  data[index] = LEVEL * Math.sin((2 * Math.PI * HZ * index) / RATE);
});
const engine = createEngine({ loader: new BufferLoader() });
/** The sine as a library audio of this device: the mixer reads it from its conformed file */
const stored = storeLibrary('edge-clicks', { 'sine.wav': sine });

/** A quarter of a cycle in: the sine's peak */
const PEAK = 1 / (4 * HZ);

/** A clip cut at a peak, without fades, with the project's edge fades on or off */
const project = edgeFades => ({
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
  markers: [],
  edgeFades
});

/** Every step between two samples steeper than the sine's own slope, in what the master plays */
const clicksOf = async edgeFades => {
  await stored;
  engine.setMix(mix(project(edgeFades)));
  await wait(200);

  const capture = engine.tap('master', 'capture');
  await capture.start();
  engine.play(0);
  await wait(1200);
  const recording = await capture.stop();
  engine.pause(0);
  await wait(100);

  // The steepest a sine of this level and pitch goes, sample to sample; louder steps are clicks
  const slope = LEVEL * 2 * Math.sin((Math.PI * HZ) / RATE);
  const clicks = [];
  let previous = 0;
  const first = recording.blocks[0]?.frame ?? 0;
  recording.blocks.forEach(block => {
    const left = block.channels[0] ?? new Float32Array(128);
    left.forEach((value, index) => {
      const step = Math.abs(value - previous);
      if (step > slope * 1.5) {
        // Where its frame says, should the audio thread have skipped a block
        const frame = recording.timelineFrame + block.frame - first + index;
        clicks.push({ at: frame / RATE, stepDb: 20 * Math.log10(step), overSlope: step / slope });
      }
      previous = value;
    });
  });
  return clicks;
};

describe('clicks at clip edges', () => {
  it('finds no step at the edges with the edge fades on, and the steps back with them off', async () => {
    // A click: the browser lets the audio context run only after a gesture
    await userEvent.click(document.body);

    const faded = await clicksOf(true);
    const cut = await clicksOf(false);

    await commands.writeFile(
      '.visual/measures/edge-clicks.json',
      JSON.stringify({ edgeFadesOn: faded, edgeFadesOff: cut }, null, 2)
    );
    expect(faded).toEqual([]);
    // One at the start, one at the end: where the clip is cut
    expect(cut.map(click => Math.round(click.at * 100) / 100)).toEqual([0.25, 0.75]);
  });
});
