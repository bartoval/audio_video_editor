/**
 * The mixer's rings in a browser (ADR 016, stage 3): the reader worker reading conformed files
 * from OPFS, the mixer on the audio thread, measured at the master's output.
 * - A loop over a click track is exact to the sample over 100 wraps: a short loop, played from a
 *   window filled once, and one longer than a ring, on a fresh ring each wrap.
 * - A reader stalled for 200 ms is absorbed; stalled for 3 s it starves the mixer, which fades
 *   out and back in: no step steeper than the signal's own slope (as C3 measures clicks). Which
 *   stalls in between are absorbed says what the low-water mark buys.
 * - A clip whose audio is not on this device does not hold a play.
 * - The pool grows while it plays, before the clips that need it start: their frames are the
 *   offline render's, bit for bit.
 * - How long a new request takes to be served by each way of reading (read-only sync access
 *   handles, getFile and a slice read with FileReaderSync, or its arrayBuffer), with the page
 *   idle and busy: the reader's choice must not wait for the page. Numbers in
 *   .visual/measures/rings-<browser>.json.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { commands, userEvent } from 'vitest/browser';
import { createClip } from '../../src/project';
import { PROJECT_VERSION } from '../../src/project/model';
import { mix } from '../../src/project/mix';
import { createEngine, PROJECT_RATE } from '../../src/lib/audio/engine';
import { audioContext } from '../../src/lib/audio/engine/context';
import { readRequest, readWritten, ringCount } from '../../src/lib/audio/mixer/rings';
import BufferLoader from '../../src/services/local/BufferLoader';
import { storeLibrary } from './conformedLibrary';

const RATE = PROJECT_RATE;
const browser = /Firefox/.test(navigator.userAgent) ? 'firefox' : 'chromium';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const measures = { browser };

const makeAudio = (seconds, sample) => {
  const buffer = new AudioBuffer({ length: seconds * RATE, numberOfChannels: 2, sampleRate: RATE });
  for (let channel = 0; channel < 2; channel++) {
    const data = buffer.getChannelData(channel);
    for (let index = 0; index < data.length; index++) data[index] = sample(channel, index);
  }
  return buffer;
};

const HZ = 220;
const LEVEL = 0.5;
const LIBRARY = {
  // A click every 100 frames, each of its own level, over a quiet ramp: no two frames alike nearby
  'clicks.wav': makeAudio(12, (channel, index) =>
    index % 100 === 0
      ? 0.3 + ((index / 100) % 1000) / 2500
      : ((index % 977) / 977 - 0.5) * 0.01 * (channel + 1)
  ),
  'sine.wav': makeAudio(30, (_, index) => LEVEL * Math.sin((2 * Math.PI * HZ * index) / RATE))
};
const loader = new BufferLoader();

const project = clip => ({
  version: PROJECT_VERSION,
  edgeFades: false,
  video: null,
  bpm: 120,
  rows: [{ id: 'r' }],
  clips: { c: createClip({ id: 'c', rowId: 'r', ...clip }) },
  markers: []
});

const ready = engine =>
  new Promise(resolve => {
    const check = status => {
      if (status.clips.c?.state !== 'ready') return;
      unsubscribe();
      resolve();
    };
    const unsubscribe = engine.status.subscribe(check);
    check(engine.status.get());
  });

/** What the master played while `run` ran, as one signal by context frame */
const record = async (engine, run) => {
  const capture = engine.tap('master', 'capture');
  await capture.start();
  await run();
  const recording = await capture.stop();
  const first = recording.blocks[0].frame;
  const left = new Float32Array(recording.blocks.at(-1).frame - first + 128);
  recording.blocks.forEach(block => left.set(block.channels[0], block.frame - first));
  return { left, blocks: recording.blocks };
};

beforeAll(async () => {
  // A click: the browser lets the audio context run only after a gesture
  await userEvent.click(document.body);
  await storeLibrary('rings-test', LIBRARY);
});

afterAll(() =>
  commands.writeFile(`.visual/measures/rings-${browser}.json`, JSON.stringify(measures, null, 2))
);

describe(`rings, in ${browser}`, () => {
  // Small rings, so that a loop longer than one is still short: 8192 stereo frames, 170 ms
  const small = {
    samples: 1 << 14,
    priming: 2048,
    horizon: 12000,
    margin: 1024,
    lowWater: 4096,
    chunk: 4096
  };

  it.each([
    // 101 passes take 5.1 s and 25.3 s: the rest is room for a slow start (CI's sound server)
    ['a short loop, from a window filled once', 2400, 8],
    ['a loop longer than a ring, on a fresh ring each wrap', 12000, 30]
  ])('wraps %s on the sample, 100 times', { timeout: 60000 }, async (_, length, seconds) => {
    const engine = createEngine({ loader, mixer: true, rings: small });
    engine.setMix(mix(project({ audioId: 'clicks.wav', start: 0, source: { start: 0, end: 12 } })));
    await ready(engine);
    const start = 4800;
    engine.setLoop({ start: start / RATE, end: (start + length) / RATE });

    const { left, blocks } = await record(engine, async () => {
      engine.play(start / RATE);
      await wait(seconds * 1000);
      engine.pause(0);
    });

    // From the first frame heard, the output repeats every `length` frames, bit for bit: the
    // loop's fades fall on the same frames of every pass
    const first = blocks.find(block => block.timeline !== null).frame - blocks[0].frame;
    const wraps = 100;
    expect(left.length - first, 'frames recorded from the first heard').toBeGreaterThanOrEqual(
      (wraps + 1) * length
    );
    let different = 0;
    // The first pass starts with the play's own fade-in, the others with the loop's: from the second
    for (let n = first + length; n < first + wraps * length; n++) {
      if (left[n] !== left[n + length]) different++;
    }
    expect(different).toBe(0);
    // And it is the click track: a click each 100 frames, at its level
    const pass = left.subarray(first + 2 * length, first + 3 * length);
    const source = LIBRARY['clicks.wav'].getChannelData(0);
    for (let n = 400; n < length - 400; n++) expect(pass[n]).toBe(source[start + n]);

    const rings = engine.ringStatus();
    expect(rings.starvedFrames).toBe(0);
    measures[`loop of ${length} frames`] = {
      wraps,
      starvedFrames: rings.starvedFrames,
      method: rings.method
    };
  });

  /** The steepest step in a signal, over the sine's own steepest */
  const steepest = signal => {
    const slope = LEVEL * 2 * Math.sin((Math.PI * HZ) / RATE);
    let worst = 0;
    for (let n = 1; n < signal.length; n++)
      worst = Math.max(worst, Math.abs(signal[n] - signal[n - 1]));
    return worst / slope;
  };

  it(
    'absorbs a reader stalled for 200 ms, and survives one stalled for 3 s without a click',
    { timeout: 60000 },
    async () => {
      const engine = createEngine({ loader, mixer: true });
      const fixture = project({ audioId: 'sine.wav', start: 0, source: { start: 0, end: 30 } });
      engine.setMix(mix(fixture));
      await ready(engine);

      const short = await record(engine, async () => {
        engine.play(0);
        await wait(600);
        engine.stallReader(200);
        await wait(1200);
      });
      expect(engine.ringStatus().starvedFrames).toBe(0);
      expect(steepest(short.left)).toBeLessThan(1.01);

      const long = await record(engine, async () => {
        engine.stallReader(3000);
        await wait(4500);
      });
      const starved = engine.ringStatus().starvedFrames;
      engine.pause(0);

      expect(starved).toBeGreaterThan(0);
      // It fell silent, and came back at its level
      const silent = long.left.findIndex(
        (value, n) => n > 4800 && value === 0 && long.left[n + 1] === 0
      );
      expect(silent).toBeGreaterThan(0);
      expect(Math.max(...long.left.subarray(long.left.length - 4800))).toBeGreaterThan(
        LEVEL * 0.99
      );
      // The sine's own slope, plus a 4 ms fade's step at most
      const worst = steepest(long.left);
      expect(worst).toBeLessThan(
        1 + LEVEL / 192 / (LEVEL * 2 * Math.sin((Math.PI * HZ) / RATE)) + 0.01
      );
      measures.stalls = {
        'starved frames after 200 ms': 0,
        'starved frames after 3 s': starved,
        'steepest step over the sine own, 3 s stall': Number(worst.toFixed(4))
      };
    }
  );

  it('absorbs every stall shorter than what its rings keep ahead', { timeout: 60000 }, async () => {
    const engine = createEngine({ loader, mixer: true });
    const fixture = project({ audioId: 'sine.wav', start: 0, source: { start: 0, end: 30 } });
    engine.setMix(mix(fixture));
    await ready(engine);
    engine.play(0);
    await wait(600);

    // A sliding stereo ring is refilled below 1.37 s ahead (half of it) and holds 2.48 s at most
    const starved = {};
    let before = 0;
    for (const stall of [500, 1000, 1500, 2000, 2500]) {
      engine.stallReader(stall);
      await wait(stall + 800);
      const now = engine.ringStatus().starvedFrames;
      starved[`${stall} ms`] = now - before;
      before = now;
    }
    engine.pause(0);

    expect(starved['500 ms']).toBe(0);
    expect(starved['1000 ms']).toBe(0);
    expect(starved['2500 ms']).toBeGreaterThan(0);
    measures['starved frames by stall'] = starved;
  });

  it('starts at once when a clip has no audio on this device', { timeout: 30000 }, async () => {
    const engine = createEngine({ loader, mixer: true });
    const fixture = project({ audioId: 'sine.wav', start: 0, source: { start: 0, end: 30 } });
    fixture.clips.gone = createClip({
      id: 'gone',
      rowId: 'r',
      audioId: 'not-here.wav',
      start: 0,
      source: { start: 0, end: 30 }
    });
    engine.setMix(mix(fixture));
    await ready(engine);
    await new Promise(resolve => {
      const check = status => status.clips.gone?.state === 'error' && resolve();
      engine.status.subscribe(check);
      check(engine.status.get());
    });

    // When the mixer itself starts each play, on the audio clock: the first block that plays
    // after the frame it was asked at (the time heard is uneven in a headless Firefox)
    const context = audioContext();
    const asked = [];
    const { blocks } = await record(engine, async () => {
      for (let play = 0; play < 4; play++) {
        asked.push(context.currentTime * RATE);
        engine.play(play * 5);
        await wait(700);
        engine.pause(0);
        await wait(100);
      }
    });
    const times = asked.map((frame, play) => {
      const next = asked[play + 1] ?? Infinity;
      const first = blocks.find(
        block => block.frame >= frame && block.frame < next && block.timeline !== null
      );
      return first ? Math.round(((first.frame - frame) / RATE) * 1000) : null;
    });
    measures['ms from play to the mixer playing, a clip missing'] = times;
    // Not the 2 s a play gives audio that may still come
    for (const ms of times) {
      expect(ms, `plays started after ${times} ms`).not.toBeNull();
      expect(ms, `plays started after ${times} ms`).toBeLessThan(300);
    }
  });

  it(
    'grows its pool while it plays, ahead of the clips that need it',
    { timeout: 30000 },
    async () => {
      const engine = createEngine({ loader, mixer: true });
      const fixture = project({ audioId: 'sine.wav', start: 0, source: { start: 0, end: 30 } });
      // 40 more clips from 2 s on: with the first, more than the pool's 32 rings
      for (let index = 0; index < 40; index++) {
        const id = `more-${String(index).padStart(2, '0')}`;
        fixture.rows.push({ id });
        fixture.clips[id] = createClip({
          id,
          rowId: id,
          audioId: 'clicks.wav',
          start: 2,
          source: { start: index * 0.01, end: 12 },
          gain: 0.02
        });
      }
      const mixed = mix(fixture);
      engine.setMix(mixed);
      await new Promise(resolve => {
        const check = status =>
          Object.keys(fixture.clips).every(id => status.clips[id]?.state === 'ready') && resolve();
        engine.status.subscribe(check);
        check(engine.status.get());
      });
      await wait(300);
      const before = engine.ringStatus().rings;

      const { blocks } = await record(engine, async () => {
        engine.play(0);
        await wait(4000);
      });
      engine.pause(0);
      const after = engine.ringStatus();

      // Every frame played is the offline render's, bit for bit: no frame starved, no step
      const rendered = await engine.renderOffline(mixed, { end: 4.5 });
      const expected = [0, 1].map(channel => rendered.getChannelData(channel));
      let compared = 0;
      let different = 0;
      for (const block of blocks) {
        if (block.timeline === null || block.split !== 128 || block.timeline + 128 > 4.5 * RATE)
          continue;
        for (let channel = 0; channel < 2; channel++) {
          for (let n = 0; n < 128; n++) {
            if (block.channels[channel][n] !== expected[channel][block.timeline + n]) different++;
          }
        }
        compared++;
      }

      expect(before).toBe(32);
      expect(after.rings).toBeGreaterThan(32);
      expect(after.starvedFrames).toBe(0);
      expect(compared).toBeGreaterThan(1000);
      expect(different).toBe(0);
      measures['pool grown while playing'] = {
        before,
        after: after.rings,
        starvedFrames: after.starvedFrames,
        comparedBlocks: compared
      };
    }
  );

  it('serves a new request within a few milliseconds', { timeout: 60000 }, async () => {
    /** A turn of the event loop, without a timer's delay */
    const channel = new MessageChannel();
    const turn = () =>
      new Promise(resolve => {
        channel.port1.onmessage = resolve;
        channel.port2.postMessage(0);
      });

    /**
     * ms from a request appearing in a ring's header to its first frames being written, over 30
     * seeks; `busy`: the page does not yield while it waits, to see whether reads need it
     */
    const serveTimes = async (engine, busy = false) => {
      const { memory, rings } = engine.ringMemory();
      const times = [];
      times.asked = 0;
      for (let seek = 0; seek < 30; seek++) {
        const before = Array.from(
          { length: ringCount(memory, rings) },
          (_, ring) => readRequest(memory, rings, ring)?.generation
        );
        // Far from where it stands: past what its ring holds, so a fresh one is asked for
        engine.seek((seek % 2 ? 4 : 20) + seek * 0.01);
        const deadline = performance.now() + 300;
        let asked = null;
        let ring = -1;
        while (asked === null && performance.now() < deadline) {
          for (let index = 0; index < before.length && asked === null; index++) {
            const request = readRequest(memory, rings, index);
            if (request && request.source >= 0 && request.generation !== before[index]) {
              asked = performance.now();
              ring = index;
            }
          }
          if (!busy) await turn();
        }
        if (asked !== null) times.asked++;
        while (asked !== null && performance.now() < deadline) {
          const request = readRequest(memory, rings, ring);
          const written = readWritten(memory, rings, ring);
          if (
            request &&
            written.generation === (request.generation & 0xffffff) &&
            written.frames > 0
          ) {
            times.push(performance.now() - asked);
            break;
          }
          if (!busy) await turn();
        }
        await wait(60);
      }
      return Object.assign(
        times.sort((a, b) => a - b),
        { asked: times.asked }
      );
    };
    const summary = times => ({
      asked: times.asked,
      served: times.length,
      medianMs: times.length ? Number(times[Math.floor(times.length / 2)].toFixed(2)) : null,
      worstMs: times.length ? Number(times.at(-1).toFixed(2)) : null
    });
    const fixture = project({ audioId: 'sine.wav', start: 0, source: { start: 0, end: 30 } });

    const engine = createEngine({ loader, mixer: true });
    engine.setMix(mix(fixture));
    await ready(engine);
    await wait(300);
    const chosen = engine.ringStatus().method;
    const times = { [chosen]: summary(await serveTimes(engine)) };
    // With the page busy the whole time: served only if reads do not need the page's thread
    times[`${chosen}, page busy`] = summary(await serveTimes(engine, true));

    // The other ways to read
    for (const method of ['reader', 'slice'].filter(name => name !== chosen)) {
      const other = createEngine({ loader, mixer: true, rings: { method } });
      other.setMix(mix(fixture));
      await ready(other);
      await wait(300);
      times[method] = summary(await serveTimes(other));
      times[`${method}, page busy`] = summary(await serveTimes(other, true));
    }
    measures.serve = { chosen, ...times };

    // The reader's own choice serves every request in a few ms, the page busy or not
    for (const run of [chosen, `${chosen}, page busy`]) {
      expect(times[run].served).toBe(30);
      expect(times[run].medianMs).toBeLessThan(10);
      expect(times[run].worstMs).toBeLessThan(50);
    }
  });
});
