import { describe, it, expect, vi, beforeEach } from 'vitest';

/** One context whose clock the tests move */
const fake = vi.hoisted(() => ({
  context: {
    currentTime: 10,
    sampleRate: 48000,
    destination: { name: 'speakers' },
    createGain: () => {
      const gain = {
        value: 1,
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        cancelScheduledValues: vi.fn()
      };
      fake.gains.push(gain);
      return { context: fake.context, gain, connect() {}, disconnect() {} };
    }
  },
  /** Every clip wired, in order */
  wired: [],
  /** Every audio loaded, in order */
  loaded: [],
  /** Every gain made: the master, the transport */
  gains: []
}));

vi.mock('../context', () => ({
  audioContext: () => fake.context,
  resume: vi.fn(async () => {})
}));

vi.mock('../graph', async importOriginal => {
  const { eqOf, fadesOf, toFrames, declickIn, DECLICK } = await importOriginal();

  return {
    eqOf,
    fadesOf,
    toFrames,
    declickIn,
    DECLICK,
    wireClip: vi.fn((context, destination, options) => {
      const nodes = {
        options,
        destination,
        volume: {
          setMasterGain: vi.fn(),
          setVolumeData: vi.fn(),
          master: { gain: { setTargetAtTime: vi.fn() } }
        },
        pan: { setValue: vi.fn() },
        eq: { set: vi.fn(), listen: vi.fn(), spectrum: vi.fn(() => [-20]) },
        source: { onended: null },
        start: vi.fn(),
        stopAt: vi.fn(),
        release: vi.fn()
      };
      fake.wired.push(nodes);
      return nodes;
    }),
    startClip: vi.fn((nodes, timing) => {
      nodes.timing = timing;
    })
  };
});

/** A clip's audio: resolves when the test says, a stretch of it too */
vi.mock('../sources', async importOriginal => {
  const { regionOf } = await importOriginal();

  return {
    regionOf,
    loadClipAudio: vi.fn((source, clip) => {
      let ready;
      const audio = { duration: clip.duration, sampleRate: 48000 };
      const loading = new Promise(resolve => (ready = () => resolve(audio)));
      const buffer = {
        source,
        audio,
        duration: clip.duration,
        ready,
        get: () => loading,
        stretch: vi.fn(async () => true),
        release: vi.fn(),
        getPeaks: async () => null
      };
      fake.loaded.push(buffer);
      return buffer;
    })
  };
});

vi.mock('../media', () => ({
  mediaBands: vi.fn(media => ({ bins: 128, read: vi.fn(), media }))
}));

import { AudioEngine } from '../Engine';
import { mediaBands } from '../media';
import { mix } from '../../../../project/mix';
import { clipMix } from '../../../../project/mix';
import { createClip, createProject } from '../../../../project/model';
import { createEq } from '../../../../project/eq';

const clip = (id, fields = {}) =>
  createClip({
    id,
    rowId: 'r',
    audioId: 'song.wav',
    start: 0,
    source: { start: 0, end: 10 },
    ...fields
  });

const mixOf = (...clips) =>
  mix({
    ...createProject(),
    rows: [{ id: 'r' }],
    clips: Object.fromEntries(clips.map(item => [item.id, item]))
  });

/** Let resolved audio reach the engine */
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe('AudioEngine', () => {
  let engine;

  /** An engine following a mix, every clip's audio loaded */
  const engineWith = async (...clips) => {
    engine.setMix(mixOf(...clips));
    fake.loaded.forEach(buffer => buffer.ready());
    await settle();
  };

  beforeEach(() => {
    fake.context.currentTime = 10;
    fake.wired.length = 0;
    fake.loaded.length = 0;
    fake.gains.length = 0;
    engine = new AudioEngine({ loader: { loadFromCache: async () => null } });
  });

  describe('the mix', () => {
    it('loads each clip, reporting it loading then ready', async () => {
      const seen = [];
      engine.status.subscribe(status => seen.push(status.clips.a?.state));

      engine.setMix(mixOf(clip('a', { source: { start: 2, end: 6 } })));
      expect(fake.loaded[0].source).toMatchObject({ audioId: 'song.wav', region: null });
      fake.loaded[0].ready();
      await settle();

      expect(seen).toEqual(['loading', 'ready']);
      expect(engine.status.get().clips.a).toEqual({ state: 'ready', version: 1 });
    });

    it('drops a clip that left the mix, and its audio', async () => {
      await engineWith(clip('a'), clip('b'));

      engine.setMix(mixOf(clip('b')));

      expect(fake.loaded[0].release).toHaveBeenCalled();
      expect(engine.status.get().clips.a).toBeUndefined();
    });

    it('renders the same region again at a new stretch, and reads another region anew', async () => {
      const a = clip('a');
      await engineWith(a);

      engine.setMix(mixOf({ ...a, stretch: 1.5 }));
      expect(fake.loaded[0].stretch).toHaveBeenCalledWith(1.5, 0);
      await settle();
      expect(engine.status.get().clips.a).toEqual({ state: 'ready', version: 2 });

      engine.setMix(mixOf({ ...a, stretch: 1.5, source: { start: 5, end: 10 } }));
      expect(fake.loaded).toHaveLength(2);
      expect(fake.loaded[0].release).toHaveBeenCalled();
      expect(engine.status.get().clips.a.state).toBe('loading');
    });
  });

  describe('transport', () => {
    it('starts every clip from one start time, skipping those already over', async () => {
      await engineWith(
        clip('a'),
        clip('b', { start: 20 }),
        clip('over', { source: { start: 0, end: 2 } })
      );

      engine.play(5);
      await settle();

      expect(fake.wired).toHaveLength(2);
      // Timeline time 5 plays 80 ms ahead, on a frame: 10.08 s × 48 kHz
      fake.wired.forEach(nodes => expect(nodes.timing.originFrame).toBe(483840 - 5 * 48000));
      expect(fake.wired.map(nodes => nodes.timing.start)).toEqual([0, 20]);
      expect(fake.wired[0].timing).toMatchObject({ from: 5, sampleRate: 48000 });
    });

    it('starts every clip again together when one is ready only after the start', async () => {
      engine.setMix(mixOf(clip('a'), clip('b')));
      fake.loaded[0].ready();
      engine.play(2);
      await settle();
      expect(fake.wired).toHaveLength(1);

      // b is ready 0.5 s later, past the start (10.08): a fades out, both start again together
      fake.context.currentTime = 10.5;
      fake.loaded[1].ready();
      await settle();

      expect(fake.wired[0].stopAt).toHaveBeenCalledWith(10.524);
      const [, a, b] = fake.wired;
      [a, b].forEach(nodes => {
        expect(nodes.timing.originFrame).toBe(483840 - 2 * 48000);
        // Where the timeline is at the new start, 10.58 s of context time: 2.5 s
        expect(nodes.timing.from).toBe((507840 - (483840 - 2 * 48000)) / 48000);
      });
    });

    it('plays a clip through its EQ, pan and fades', async () => {
      const eq = createEq();
      await engineWith(clip('a', { gain: 0.7, pan: 0.25, eq, fadeIn: 1 }));

      engine.play(0);
      await settle();

      const { options } = fake.wired[0];
      expect(options).toMatchObject({ gain: 0.7, pan: 0.25, eq, solo: null });
      // The fade-in it has, and an edge fade at its end
      expect(options.fades.map(curve => curve.durationTime)).toEqual([1, 0.004]);
    });

    it('gives every clip edge fades, unless the mix turns them off', async () => {
      const a = clip('a');
      await engineWith(a);
      engine.play(0);
      await settle();
      expect(fake.wired[0].options.fades.map(curve => curve.durationTime)).toEqual([0.004, 0.004]);

      engine.pause(0);
      engine.setMix({ ...mixOf(a), edgeFade: 0 });
      engine.play(0);
      await settle();
      expect(fake.wired[1].options.fades).toEqual([]);
    });

    it('leaves a muted clip out of the graph, and starts it in step when unmuted', async () => {
      const a = clip('a', { muted: true, start: 1 });
      await engineWith(a, clip('b'));

      engine.play(0);
      await settle();
      expect(fake.wired).toHaveLength(1);

      fake.context.currentTime = 12;
      engine.setMix(mixOf({ ...a, muted: false }, clip('b')));
      await settle();

      // Where the timeline is 80 ms from now: the same frame as the clip already playing
      const [b, unmuted] = fake.wired;
      expect(unmuted.timing.originFrame).toBe(b.timing.originFrame);
      expect(unmuted.timing.from).toBe((576000 + 3840 - b.timing.originFrame) / 48000);

      engine.setMix(mixOf({ ...a, muted: true }, clip('b')));
      expect(unmuted.release).toHaveBeenCalled();
      expect(b.release).not.toHaveBeenCalled();
    });

    it('stops every clip on pause, and a clip whose audio arrives later never starts', async () => {
      engine.setMix(mixOf(clip('a')));
      engine.play(0);
      engine.pause(3);
      fake.loaded[0].ready();
      await settle();

      expect(fake.wired).toHaveLength(0);

      engine.play();
      await settle();
      expect(fake.wired[0].timing.from).toBe(3);

      engine.pause(4);
      expect(fake.wired[0].stopAt).toHaveBeenCalledWith(10.024);
      expect(fake.wired[0].release).not.toHaveBeenCalled();
      await new Promise(resolve => setTimeout(resolve, 80));
      expect(fake.wired[0].release).toHaveBeenCalled();
    });

    it('fades the transport in at a start inside the timeline, and out at a pause', async () => {
      await engineWith(clip('a'));
      engine.play(0);
      await settle();
      const [, transport] = fake.gains;
      // From the start: nothing plays before, nothing to fade
      expect(transport.setValueAtTime).toHaveBeenLastCalledWith(1, 483840 / 48000);
      expect(transport.linearRampToValueAtTime).not.toHaveBeenCalled();

      // A moment from now, the audio thread being ahead, from the level it has then
      fake.context.currentTime = 11;
      engine.pause(1);
      expect(transport.cancelScheduledValues).toHaveBeenLastCalledWith(11.02);
      expect(transport.setValueAtTime).toHaveBeenLastCalledWith(1, 11.02);
      expect(transport.linearRampToValueAtTime).toHaveBeenLastCalledWith(0, 11.024);

      fake.context.currentTime = 10;
      engine.play(2);
      expect(transport.setValueAtTime).toHaveBeenLastCalledWith(0, 483840 / 48000);
      expect(transport.linearRampToValueAtTime).toHaveBeenLastCalledWith(1, 483840 / 48000 + 0.004);

      // Paused halfway through the fade-in: the fade-out starts from half
      fake.context.currentTime = 483840 / 48000 + 0.002 - 0.02;
      engine.pause(2);
      expect(transport.setValueAtTime.mock.lastCall[0]).toBeCloseTo(0.5, 9);
    });

    it('follows changes while it plays: gain, pan and EQ in place, the fades scheduled again', async () => {
      const a = clip('a', { gain: 0.5 });
      await engineWith(a);
      engine.play(0);
      await settle();
      const nodes = fake.wired[0];
      const eq = createEq();

      engine.setMix(mixOf({ ...a, gain: 0.9, pan: -1, eq }));

      expect(nodes.volume.setMasterGain).toHaveBeenCalledWith(0.9);
      expect(nodes.pan.setValue).toHaveBeenCalledWith(-1);
      expect(nodes.eq.set).toHaveBeenCalledWith(eq, { smooth: true });
      expect(nodes.volume.setVolumeData).toHaveBeenCalled();
    });

    it('schedules the fades of a playing clip again from where it is now', async () => {
      const a = clip('a', { start: 1, fadeOut: 2 });
      await engineWith(a);
      engine.play(0);
      await settle();
      const nodes = fake.wired[0];

      // 3 s later the fade-out gets longer: its clip started at 10.08 + 1 s of context time
      fake.context.currentTime = 13;
      engine.setMix(mixOf({ ...a, fadeOut: 4 }));

      const [fades, clipZero, from] = nodes.volume.setVolumeData.mock.lastCall;
      expect(fades.at(-1).durationTime).toBe(4);
      expect(clipZero).toBeCloseTo(11.08, 9);
      expect(from).toBeCloseTo(13 - 11.08, 9);
    });
  });

  describe('heard time', () => {
    it('is the timeline time at the speakers, from the first frame the play makes heard', async () => {
      const wall = vi.spyOn(performance, 'now').mockReturnValue(5000);
      await engineWith(clip('a'));
      expect(engine.heardTime()).toBeNull();

      engine.play(2);
      // The output is at 10.03 s, read 10 ms ago: the first frame (10.08 s) is not heard yet
      fake.context.getOutputTimestamp = () => ({ contextTime: 10.03, performanceTime: 4990 });
      expect(engine.heardTime()).toBeNull();

      // 0.5 s later at the output: the timeline is 0.5 s past where it started, minus the 80 ms
      fake.context.getOutputTimestamp = () => ({ contextTime: 10.53, performanceTime: 4990 });
      expect(engine.heardTime()).toBeCloseTo(2 + 0.53 + 0.01 - 0.08, 9);

      engine.pause(2.46);
      expect(engine.heardTime()).toBeNull();
      wall.mockRestore();
      delete fake.context.getOutputTimestamp;
    });
  });

  describe('playback load', () => {
    it('says when the audio clock falls behind the wall clock, and by how much', async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      const wall = vi.spyOn(performance, 'now').mockReturnValue(0);
      await engineWith(clip('a'));
      engine.play(0);
      expect(engine.status.get().playback).toEqual({
        overloaded: false,
        behindMs: 0,
        glitches: null
      });

      // A second of wall clock, a second of audio: keeping up
      fake.context.currentTime = 11;
      wall.mockReturnValue(1000);
      vi.advanceTimersByTime(1000);
      expect(engine.status.get().playback.overloaded).toBe(false);

      // The next second of wall clock renders only 0.8 s of audio
      fake.context.currentTime = 11.8;
      wall.mockReturnValue(2000);
      vi.advanceTimersByTime(1000);
      expect(engine.status.get().playback).toMatchObject({ overloaded: true });
      expect(engine.status.get().playback.behindMs).toBeCloseTo(200, 6);

      engine.pause(0);
      fake.context.currentTime = 11.9;
      wall.mockReturnValue(5000);
      vi.advanceTimersByTime(3000);
      expect(engine.status.get().playback.behindMs).toBeCloseTo(200, 6);

      wall.mockRestore();
      vi.useRealTimers();
    });

    it('counts the glitches the browser reports', async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      fake.context.playoutStats = { fallbackFramesEvents: 3 };
      await engineWith(clip('a'));
      engine.play(0);
      expect(engine.status.get().playback.glitches).toBe(0);

      fake.context.currentTime = 11;
      fake.context.playoutStats = { fallbackFramesEvents: 5 };
      vi.advanceTimersByTime(1000);
      expect(engine.status.get().playback).toMatchObject({ overloaded: true, glitches: 2 });

      delete fake.context.playoutStats;
      engine.pause(0);
      vi.useRealTimers();
    });
  });

  describe('previews', () => {
    it('hears a clip as previewed until the preview is dropped', async () => {
      const a = clip('a', { gain: 0.5 });
      await engineWith(a);
      engine.play(0);
      await settle();
      const nodes = fake.wired[0];

      engine.setPreview('a', clipMix({ ...a, gain: 0.2 }));
      expect(nodes.volume.setMasterGain).toHaveBeenLastCalledWith(0.2);

      // The project changes under the preview: still heard as previewed
      engine.setMix(mixOf({ ...a, gain: 0.8 }));
      expect(nodes.volume.setMasterGain).toHaveBeenLastCalledWith(0.2);

      engine.setPreview('a', null);
      expect(nodes.volume.setMasterGain).toHaveBeenLastCalledWith(0.8);
    });

    it('hears one band alone, now and on later plays', async () => {
      await engineWith(clip('a'));
      engine.play(0);
      await settle();
      const band = createEq().bands[1];

      engine.listen('a', band);
      expect(fake.wired[0].eq.listen).toHaveBeenCalledWith(band);

      engine.pause(0);
      engine.play(0);
      await settle();
      expect(fake.wired[1].options.solo).toBe(band);
    });
  });

  describe('audition', () => {
    it('plays one clip alone, at its gain even when muted, without fades', async () => {
      await engineWith(clip('a', { muted: true, gain: 0.6, fadeIn: 1 }));

      const audition = await engine.audition('a', { from: 2 });

      expect(fake.wired[0].options).toMatchObject({ gain: 0.6, fades: [] });
      expect(fake.wired[0].start).toHaveBeenCalledWith(0, 2);
      fake.context.currentTime = 13;
      expect(audition.currentTime()).toBe(5);
    });

    it('starts again from the start past the end, and tells when it ends', async () => {
      await engineWith(clip('a'));
      const onEnded = vi.fn();

      const audition = await engine.audition('a', { from: 12, onEnded });
      expect(audition.from).toBe(0);

      fake.wired[0].source.onended();
      expect(onEnded).toHaveBeenCalled();
      expect(fake.wired[0].release).toHaveBeenCalled();
    });

    it('follows the preview while it plays, and is measured before the timeline', async () => {
      const a = clip('a');
      await engineWith(a);
      engine.play(0);
      await settle();
      await engine.audition('a');
      const [timeline, audition] = fake.wired;
      audition.eq.spectrum.mockReturnValue([-6]);

      engine.setPreview('a', clipMix({ ...a, gain: 0.4, pan: 0.5 }));

      expect(audition.volume.master.gain.setTargetAtTime).toHaveBeenCalledWith(0.4, 10, 0.01);
      expect(audition.pan.setValue).toHaveBeenCalledWith(0.5);
      expect(engine.tap('a', 'spectrum').read([100])).toEqual([-6]);

      await engine.audition('b');
      expect(audition.release).toHaveBeenCalled();
      expect(engine.tap('a', 'spectrum').read([100])).toEqual(timeline.eq.spectrum());
    });

    it('stops when its clip leaves the mix', async () => {
      await engineWith(clip('a'));
      await engine.audition('a');

      engine.setMix(mixOf());

      expect(fake.wired[0].release).toHaveBeenCalled();
    });
  });

  describe('tap', () => {
    it('reads the bands of a media element playing outside the mix', () => {
      const media = { tagName: 'AUDIO' };

      const tap = engine.tap(media, 'bands');

      expect(mediaBands).toHaveBeenCalledWith(media);
      expect(tap).toMatchObject({ bins: 128, media });
    });

    it('refuses a measure its target does not have', () => {
      expect(() => engine.tap({}, 'spectrum')).toThrow('A media element has no spectrum tap');
      expect(() => engine.tap('a', 'bands')).toThrow('A clip has no bands tap');
      expect(() => engine.tap('master', 'spectrum')).toThrow('The master has no spectrum tap');
    });
  });

  describe('source', () => {
    it("draws a clip's audio from its samples, nothing before it exists", async () => {
      const { waveform } = engine.source('a');
      expect(await waveform.read({ start: 0, end: 1, columns: 4 })).toEqual(new Float32Array(8));

      engine.setMix(mixOf(clip('a')));
      expect(engine.source('a').status()).toEqual({ state: 'loading', version: 0 });
      const audio = fake.loaded[0].audio;
      Object.assign(audio, {
        duration: 4 / 48000,
        length: 4,
        numberOfChannels: 1,
        getChannelData: () => new Float32Array([0.5, -0.5, 1, -1])
      });
      fake.loaded[0].ready();

      expect(waveform.duration).toBe(10);
      // Two columns of two samples each: max, then min
      expect(await waveform.read({ start: 0, end: 4 / 48000, columns: 2 })).toEqual(
        new Float32Array([0.5, -0.5, 1, -1])
      );
    });
  });
});
