/**
 * Realtime null test (ADR 015): what the engine actually plays, recorded at its master, against
 * `renderOffline` of the same mix. Each recording is aligned to the render by cross-correlation and
 * subtracted; the residual must be near silence, and the offset found must be the one the engine
 * reports. The numbers go to .visual/measures/realtime-null.json.
 *
 * Headless Chromium plays to a fake device in real time: this checks the realtime graph, not the
 * timing of a real output.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { commands, userEvent } from 'vitest/browser';
import { createClip } from '../../src/project';
import { PROJECT_VERSION } from '../../src/project/model';
import { mix } from '../../src/project/mix';
import { createEngine, PROJECT_RATE } from '../../src/lib/audio/engine';
import BufferLoader from '../../src/services/local/BufferLoader';
import { storeLibrary } from './conformedLibrary';

const RATE = PROJECT_RATE;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Same numbers on every run: a linear congruential generator */
const seeded = seed => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

const makeAudio = (seconds, sample) => {
  const buffer = new AudioBuffer({ length: seconds * RATE, numberOfChannels: 2, sampleRate: RATE });
  for (let channel = 0; channel < 2; channel++) {
    const data = buffer.getChannelData(channel);
    for (let index = 0; index < data.length; index++) data[index] = sample(channel, index);
  }
  return buffer;
};

const noise = seeded(3);
const LIBRARY = {
  'noise.wav': makeAudio(6, () => noise() * 0.4 - 0.2),
  'sine.wav': makeAudio(
    6,
    (channel, index) => 0.3 * Math.sin((2 * Math.PI * (330 + channel * 110) * index) / RATE)
  )
};

/**
 * The library as the import leaves it on this device: the native engine loads the conformed
 * copies, the mixer's reader reads them through its rings. The next load may be held back for a
 * while, as a fresh import does.
 */
let delay = 0;
const files = new BufferLoader();
const late =
  method =>
  async (...args) => {
    if (delay) await wait(delay);
    return files[method](...args);
  };
const loader = {
  loadFromCache: late('loadFromCache'),
  describe: late('describe'),
  loadPeaks: id => files.loadPeaks(id),
  loadRegion: (...args) => files.loadRegion(...args)
};
/** The native engine (ADR 015) and the WASM mixer (ADR 016), each against its own render */
const ENGINES = {
  native: createEngine({ loader, native: true }),
  mixer: createEngine({ loader })
};
/** The engine under test */
let engine = ENGINES.native;
/** What the engine's realtime play must be to its render: near silence, or the same bits */
let exact = false;

/** The residual: under -100 dB for the native engine, none at all for the mixer */
const expectResidual = result => {
  if (exact) expect(result.peak).toBe(0);
  else expect(result.residualDb).toBeLessThan(-100);
};

const project = (clips, suffix = '') => ({
  version: PROJECT_VERSION,
  video: null,
  bpm: 120,
  rows: [{ id: 'r' }],
  clips: Object.fromEntries(
    clips.map((clip, index) => [
      `c${index}${suffix}`,
      createClip({ id: `c${index}${suffix}`, rowId: 'r', ...clip })
    ])
  ),
  markers: []
});

const eq = {
  on: true,
  bands: [
    { type: 'peaking', frequency: 1000, gain: 6, q: 2, on: true },
    { type: 'highshelf', frequency: 6000, gain: -6, q: 0.71, on: true }
  ]
};

const FIXTURE = project([
  {
    audioId: 'noise.wav',
    start: 0.5,
    source: { start: 0, end: 4 },
    fadeIn: 0.4,
    fadeOut: 0.6,
    fadeInCurve: 's',
    gain: 0.8,
    pan: -0.3,
    eq
  },
  { audioId: 'sine.wav', start: 0, source: { start: 0.25, end: 5 }, pan: 0.4, fadeOut: 0.5 }
]);

/**
 * A recording's channels, each block where its frame says: a block the audio thread skipped
 * leaves silence in its place instead of moving everything after it
 */
const flatten = recording => {
  const first = recording.blocks[0]?.frame ?? 0;
  const last = recording.blocks.at(-1)?.frame ?? first;
  const length = last - first + 128;
  const channels = [new Float32Array(length), new Float32Array(length)];
  recording.blocks.forEach(block => {
    block.channels.forEach((data, channel) => channels[channel]?.set(data, block.frame - first));
  });
  return channels;
};

/**
 * Where the recording sits in the render: the shift (in frames, from `expected`) with the best
 * normalised correlation over a second of it, from `start`. A second holds more than a periodic
 * tone, whose correlation would peak once a period.
 */
const align = (recorded, rendered, expected, start = 0, span = 512, window = RATE) => {
  const from = recorded.findIndex((value, index) => index >= start && Math.abs(value) > 1e-3);
  if (from < 0) return null;
  const to = Math.min(recorded.length, from + window);
  let best = { shift: 0, score: -Infinity };
  for (let shift = -span; shift <= span; shift++) {
    let product = 0;
    let energy = 0;
    for (let i = from; i < to; i++) {
      const other = rendered[expected + shift + i] ?? 0;
      product += recorded[i] * other;
      energy += other * other;
    }
    const score = energy ? product / Math.sqrt(energy) : -Infinity;
    if (score > best.score) best = { shift, score };
  }
  return best.shift;
};

/** The residual of a recording against the render, in dB under the render's level */
const residual = (recorded, rendered, at, { skip = [] } = {}) => {
  let error = 0;
  let signal = 0;
  let heard = 0;
  let compared = 0;
  let peak = 0;
  for (let i = 0; i < recorded[0].length; i++) {
    const t = at + i;
    if (t < 0 || t >= rendered[0].length || skip.some(([a, b]) => t >= a && t < b)) continue;
    for (let channel = 0; channel < 2; channel++) {
      const difference = recorded[channel][i] - rendered[channel][t];
      error += difference ** 2;
      signal += rendered[channel][t] ** 2;
      heard += recorded[channel][i] ** 2;
      compared++;
      peak = Math.max(peak, Math.abs(difference));
    }
  }
  // Where the error is: per 50 ms of the comparison
  const profile = [];
  for (let start = 0; start < recorded[0].length; start += RATE / 20) {
    let e = 0;
    let sig = 0;
    for (let i = start; i < Math.min(recorded[0].length, start + RATE / 20); i++) {
      const t = at + i;
      if (t < 0 || t >= rendered[0].length || skip.some(([a, b]) => t >= a && t < b)) continue;
      e += (recorded[0][i] - rendered[0][t]) ** 2;
      sig += rendered[0][t] ** 2;
    }
    if (sig) profile.push(Math.round(10 * Math.log10(e / sig)));
  }
  return {
    profile: profile.slice(0, 12),
    residualDb: 10 * Math.log10(error / signal),
    peak,
    renderedRms: Math.sqrt(signal / compared),
    recordedRms: Math.sqrt(heard / compared)
  };
};

const results = {};

/**
 * Do `before`, then record while doing `run` and for `seconds`, and compare the recording with
 * the render of `against`
 */
const measure = async (name, { against, from = 0, seconds, before, run, skipBefore }) => {
  await before?.();
  const capture = engine.tap('master', 'capture');
  await capture.start();
  await run();
  await wait(seconds * 1000);
  const recording = await capture.stop();
  engine.pause(0);

  // Rendered from where playback starts, as it plays: silence before, filters starting there
  const rendered = await engine.renderOffline(mix(against), { start: from, end: 6 });
  const renderedChannels = [0, 1].map(channel => {
    const data = new Float32Array(6 * RATE);
    data.set(rendered.getChannelData(channel), Math.round(from * RATE));
    return data;
  });
  const recorded = flatten(recording);
  // Compared from where the timeline reaches `skipBefore`: what plays before belongs elsewhere
  const skipFrame = typeof skipBefore === 'function' ? skipBefore() : skipBefore;
  const start = Math.max(0, (skipFrame ?? 0) - recording.timelineFrame);
  const shift = align(recorded[0], renderedChannels[0], recording.timelineFrame, start);
  const at = recording.timelineFrame + (shift ?? 0);
  const skip = skipFrame ? [[-Infinity, skipFrame]] : [];
  const steps = recording.blocks
    .slice(1)
    .map((block, index) => block.frame - recording.blocks[index].frame);
  name = `${exact ? 'mixer' : 'native'}: ${name}`;
  results[name] = {
    offsetFrames: shift,
    ...residual(recorded, renderedChannels, at, { skip }),
    blocks: recording.blocks.length,
    irregular: steps.filter(step => step !== 128).slice(0, 10),
    firstFrame: recording.blocks[0]?.frame,
    timelineFrame: recording.timelineFrame
  };
  await commands.writeFile('.visual/measures/realtime-null.json', JSON.stringify(results, null, 2));
  return results[name];
};

describe.each(Object.keys(ENGINES))('realtime null test: %s', { timeout: 30000 }, kind => {
  beforeAll(async () => {
    engine = ENGINES[kind];
    exact = kind === 'mixer';
    // A click: the browser lets the audio context run only after a gesture
    await userEvent.click(document.body);
    await storeLibrary('realtime-null', LIBRARY);
    engine.setMix(mix(FIXTURE));
    await wait(200);
  });

  it('plays from 0 what the export renders', async () => {
    const result = await measure('play from 0', {
      against: FIXTURE,
      seconds: 2,
      run: () => engine.play(0)
    });

    expect(result.offsetFrames).toBe(0);
    expectResidual(result);
  });

  it('plays from inside a fade what the export renders there', async () => {
    const result = await measure('seek into a fade-in', {
      against: FIXTURE,
      from: 0.7,
      seconds: 1.5,
      run: () => engine.play(0.7)
    });

    expect(result.offsetFrames).toBe(0);
    expectResidual(result);
  });

  it('plays the loop again from its start after the wrap', async () => {
    const result = await measure('loop wrap', {
      against: FIXTURE,
      from: 1,
      seconds: 1.2,
      before: async () => {
        engine.play(1);
        await wait(800);
      },
      // The wrap, as PlaybackCommands does it: back to the loop's start
      run: () => {
        engine.pause(1);
        engine.play();
      },
      // What played before the wrap is not compared
      skipBefore: RATE
    });

    expect(result.offsetFrames).toBe(0);
    expectResidual(result);
  });

  it('plays a gain change from where it is made', async () => {
    const louder = { ...FIXTURE, clips: { ...FIXTURE.clips } };
    louder.clips.c1 = { ...FIXTURE.clips.c1, gain: 0.25 };
    let changedAt = 0;
    const result = await measure('gain change while playing', {
      against: louder,
      seconds: 1,
      run: async () => {
        engine.play(2);
        await wait(300);
        changedAt = Math.round((2 + 0.3) * RATE);
        engine.setMix(mix(louder));
      },
      // Before the change it played the old gain: only after it is compared
      skipBefore: () => changedAt + RATE / 4
    });

    expectResidual(result);
    engine.setMix(mix(FIXTURE));
  });

  it('starts every clip together right after an import, when the audio comes late', async () => {
    delay = 300;
    const fresh = project(
      Object.values(FIXTURE.clips).map(({ id: _id, ...clip }) => clip),
      '-new'
    );
    engine.setMix(mix(fresh));
    const result = await measure('play right after import', {
      against: fresh,
      seconds: 1.5,
      run: () => engine.play(0)
    });
    delay = 0;

    expect(result.offsetFrames).toBe(0);
    expectResidual(result);
    await commands.writeFile(
      '.visual/measures/realtime-null.json',
      JSON.stringify(results, null, 2)
    );
  });

  it.runIf(kind === 'mixer')('read every clip through its rings, and none was starved', () => {
    const rings = engine.ringStatus();

    expect(['sync', 'slice']).toContain(rings.method);
    expect(rings.rings).toBeGreaterThan(0);
    expect(rings.starvedFrames).toBe(0);
  });
});
