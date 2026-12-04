/**
 * The pan of projects saved before version 3 (ADR 015): a PannerNode at (x, 0, 1 − |x|) played
 * them. Migrated, the engine plays them on a StereoPannerNode: they must sound the same.
 */
import { describe, it, expect } from 'vitest';
import { createClip, migrateProject } from '../../src/project';
import { mix } from '../../src/project/mix';
import { createEngine, PROJECT_RATE } from '../../src/lib/audio/engine';

const RATE = PROJECT_RATE;
const LENGTH = RATE / 2;

/** Half a second of a different tone on each channel */
const makeAudio = channels => {
  const buffer = new AudioBuffer({ length: LENGTH, numberOfChannels: channels, sampleRate: RATE });
  for (let channel = 0; channel < channels; channel++) {
    const hz = channel ? 660 : 440;
    buffer
      .getChannelData(channel)
      .forEach(
        (_, index, data) => (data[index] = 0.5 * Math.sin((2 * Math.PI * hz * index) / RATE))
      );
  }
  return buffer;
};

const LIBRARY = { 'mono.wav': makeAudio(1), 'stereo.wav': makeAudio(2) };
const engine = createEngine({
  loader: { loadFromCache: async id => LIBRARY[id] ?? null },
  native: true
});

/** How the app played a pan before version 3 */
const renderWithPanner = async (audio, pan) => {
  const context = new OfflineAudioContext({
    numberOfChannels: 2,
    length: LENGTH,
    sampleRate: RATE
  });
  const source = context.createBufferSource();
  source.buffer = audio;
  const panner = context.createPanner();
  panner.panningModel = 'equalpower';
  panner.setPosition(pan, 0, 1 - Math.abs(pan));
  source.connect(panner);
  panner.connect(context.destination);
  source.start(0);
  return context.startRendering();
};

/** A version 2 project with one clip, as saved */
const savedProject = (audioId, pan) => ({
  version: 2,
  video: null,
  bpm: 120,
  rows: [{ id: 'r' }],
  clips: { a: createClip({ id: 'a', rowId: 'r', audioId, source: { start: 0, end: 0.5 }, pan }) },
  markers: []
});

const largestDifference = (a, b) => {
  let largest = 0;
  for (let channel = 0; channel < 2; channel++) {
    const x = a.getChannelData(channel);
    const y = b.getChannelData(channel);
    for (let index = 0; index < x.length; index++) {
      largest = Math.max(largest, Math.abs(x[index] - y[index]));
    }
  }
  return largest;
};

describe('pan of projects saved before version 3', () => {
  for (const audioId of Object.keys(LIBRARY)) {
    for (const pan of [-1, -0.8, -0.3, 0, 0.25, 0.6, 1]) {
      it(`sounds the same migrated: ${audioId} at ${pan}`, async () => {
        const { project: migrated } = migrateProject(savedProject(audioId, pan));
        // Only the pan is compared: the old player had no edge fades
        const project = { ...migrated, edgeFades: false };

        const before = await renderWithPanner(LIBRARY[audioId], pan);
        const after = await engine.renderOffline(mix(project), { end: 0.5 });

        expect(largestDifference(before, after)).toBeLessThan(1e-6);
      });
    }
  }
});
