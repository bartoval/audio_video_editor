/**
 * The mixer's control (ADR 016): ramps, groups applied at their frame, the transport (pause,
 * waiting for audio, its time limit), the audition, Listen, the taps, 64-bit frames and the ABI
 * check. In Node, on src/lib/audio/mixer/mixer.wasm as committed.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  AUDITION,
  MAX_MEMORY,
  MixerLink,
  OfflineMixer,
  RECORD,
  StaleModuleError,
  TRANSPORT,
  createInstance,
  createMemory,
  listenRecord,
  record,
  sourceChannels,
  sourceRecord,
  voiceRecords
} from '../../src/lib/audio/mixer/module.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const bytes = readFileSync(
  path.join(here, '..', '..', 'src', 'lib', 'audio', 'mixer', 'mixer.wasm')
);
const RATE = 48000;
const BLOCK = 128;

const mixer = new OfflineMixer(bytes, { sampleRate: RATE, maxBytes: 64 << 20 });
const link = new MixerLink(mixer.memory, mixer.instance.layout);
let context = 0;

/** The next block: [left, right], copied */
const block = () => {
  const [left, right] = mixer.instance.process(context);
  context += BLOCK;
  return [Float32Array.from(left), Float32Array.from(right)];
};

/** `count` blocks, joined */
const blocks = count => {
  const left = [];
  const right = [];
  for (let i = 0; i < count; i++) {
    const [l, r] = block();
    left.push(...l);
    right.push(...r);
  }
  return [left, right];
};

/** A stereo source of `frames`: `left` on the left, silence on the right */
const source = (frames, left = () => 0.5) => {
  const data = new Float32Array(frames);
  for (let i = 0; i < frames; i++) data[i] = left(i);
  return {
    length: frames,
    numberOfChannels: 2,
    getChannelData: c => (c ? new Float32Array(frames) : data)
  };
};

/** One voice of `audio` at slot 0, from timeline `start` seconds, no fades, no EQ */
const voice = (audio, { start = 0, gain = 1, ready = true, eq = null } = {}) => {
  const address = mixer.heap.alloc(audio.length * 8);
  const view = new Float32Array(mixer.memory.buffer, address, audio.length * 2);
  const left = audio.getChannelData(0);
  const right = audio.getChannelData(1);
  for (let i = 0; i < audio.length; i++) {
    view[i * 2] = left[i];
    view[i * 2 + 1] = right[i];
  }
  return [
    ...voiceRecords(0, {
      start,
      offset: 0,
      length: audio.length,
      duration: audio.length / RATE,
      muted: false,
      order: 0,
      gain,
      pan: 0,
      fades: { in: 0, out: 0, inCurve: 'linear', outCurve: 'linear' },
      eq,
      solo: null
    }),
    sourceRecord(0, address, 2, audio.length, ready)
  ];
};

beforeEach(() => {
  mixer.reset();
  context = 0;
});

describe('ramps and groups', () => {
  it('ramps a gain change over 5 ms, linearly, from the next block', () => {
    mixer.apply([...voice(source(RATE)), record(RECORD.PLAY, -1, [0], 0)]);
    blocks(2);
    mixer.apply([record(RECORD.VOICE_MIX, 0, [0.25, 0])]);
    const [left] = blocks(3);

    for (let k = 0; k < 240; k++)
      expect(left[k]).toBeCloseTo(0.5 * (1 - (0.75 * (k + 1)) / 240), 6);
    expect(left[240]).toBe(0.125);
    expect(left[300]).toBe(0.125);
  });

  it('applies a group stamped with a frame at that frame, inside a block', () => {
    mixer.apply([...voice(source(RATE)), record(RECORD.PLAY, -1, [0], 0)]);
    blocks(10);
    link.send([record(RECORD.VOICE_MIX, 0, [0, 0])], 1300);
    const [left] = blocks(1);

    expect(left[1300 - 1280 - 1]).toBe(0.5);
    expect(left[1300 - 1280]).toBeLessThan(0.5);
    expect(link.status().applied).toBeGreaterThan(0);
  });

  it('keeps a group that does not fit, and sends it once the mixer has read the queue', async () => {
    mixer.apply([...voice(source(RATE)), record(RECORD.PLAY, -1, [0], 0)]);
    const big = Array.from({ length: 3000 }, () => record(RECORD.VOICE_MIX, 0, [1, 0]));
    const first = link.send(big);
    const second = link.send(big);
    block();
    expect(link.status().applied).toBe(first);
    // The next try, a frame later
    await new Promise(resolve => setTimeout(resolve, 40));
    block();
    expect(link.status().applied).toBe(second);
  });
});

describe('transport', () => {
  it('fades a pause out over 4 ms, then stands where it was asked to', () => {
    mixer.apply([...voice(source(RATE)), record(RECORD.PLAY, -1, [0], 0)]);
    blocks(4);
    mixer.apply([record(RECORD.PAUSE, -1, [], 12345)]);
    const [left] = blocks(3);

    expect(left[0]).toBe(0.5);
    expect(left[96]).toBeCloseTo(0.25, 6);
    expect(left[191]).toBeCloseTo(0.5 / 192, 6);
    expect(left.slice(192).every(value => value === 0)).toBe(true);
    expect(link.status()).toMatchObject({ transport: TRANSPORT.STOPPED, timelineFrame: 12345 });
  });

  it('waits for the audio of the first second, up to its limit, then plays without it', () => {
    mixer.apply([...voice(source(RATE), { ready: false }), record(RECORD.PLAY, -1, [1024], 0)]);
    const [waiting] = blocks(8);
    expect(link.status().transport).toBe(TRANSPORT.WAITING);
    expect(waiting.every(value => value === 0)).toBe(true);

    blocks(2);
    expect(link.status()).toMatchObject({ transport: TRANSPORT.PLAYING, silenced: 1 });
  });

  it('fades a voice in over 4 ms when its audio arrives during the play', () => {
    const audio = voice(source(RATE), { ready: false });
    mixer.apply([...audio, record(RECORD.PLAY, -1, [0], 0)]);
    blocks(2);
    const late = audio.at(-1);
    mixer.apply([{ ...late, v: [...late.v.slice(0, 5), 1] }]);
    const [left] = blocks(2);

    expect(left[0]).toBeCloseTo(0.5 / 192, 6);
    expect(left[191]).toBe(0.5);
  });

  it('counts frames in 64 bits: a clip 12.5 hours in plays on its frame', () => {
    const start = 45000;
    const frame = start * RATE;
    expect(frame).toBeGreaterThan(2 ** 31);
    mixer.apply([...voice(source(RATE), { start }), record(RECORD.PLAY, -1, [0], frame - 1000)]);
    const [left] = blocks(10);

    expect(left[999]).toBe(0);
    expect(left[1000]).toBe(0.5);
    expect(link.status().timelineFrame).toBe(frame - 1000 + 10 * BLOCK);
  });
});

describe('audition', () => {
  it('plays one voice alone from a frame in it, without fades, then ends', () => {
    mixer.apply(voice(source(1000, i => i / 1000)));
    mixer.apply([record(RECORD.AUDITION_PLAY, 0, [], 500)]);
    const [left] = blocks(5);

    expect(left[0]).toBeCloseTo(0.5, 6);
    expect(left[499]).toBeCloseTo(0.999, 6);
    expect(left[500]).toBe(0);
    expect(link.status().audition).toBe(AUDITION.ENDED);
  });

  it('gives the tap back to the timeline voice once its audition has ended', () => {
    mixer.apply([...voice(source(RATE)), record(RECORD.TAP, 0)]);
    mixer.apply([record(RECORD.AUDITION_PLAY, 0, [], RATE - 300)]);
    blocks(4);
    expect(link.status().audition).toBe(AUDITION.ENDED);

    mixer.apply([record(RECORD.PLAY, -1, [0], 0)]);
    blocks(4);
    expect(link.voiceTap(BLOCK).every(value => value === 0.25)).toBe(true);
  });
});

/** Magnitude of a signal's spectrum at a frequency, dB */
const levelAt = (signal, frequency) => {
  const w = (2 * Math.PI * frequency) / RATE;
  let re = 0;
  let im = 0;
  for (let n = 0; n < signal.length; n++) {
    re += signal[n] * Math.cos(w * n);
    im -= signal[n] * Math.sin(w * n);
  }
  return 10 * Math.log10(re * re + im * im);
};

describe('Listen and taps', () => {
  it('hears one band alone through a band-pass at its frequency and width', () => {
    const frames = 1 << 15;
    const eq = { on: true, bands: [{ type: 'peaking', frequency: 1000, gain: 6, q: 2, on: true }] };
    mixer.apply([
      ...voice(
        source(frames, i => (i === 0 ? 1 : 0)),
        { eq }
      ),
      listenRecord(0, eq.bands[0]),
      record(RECORD.PLAY, -1, [0], 0)
    ]);
    const [left] = blocks(frames / BLOCK);

    for (const frequency of [250, 700, 1000, 1500, 4000]) {
      const w = (2 * Math.PI * frequency) / RATE;
      const w0 = (2 * Math.PI * 1000) / RATE;
      const alpha = Math.sin(w0) / (2 * 2);
      const re = (z1, z2) => [
        1 * Math.cos(0) + z1 * Math.cos(w) + z2 * Math.cos(2 * w),
        z1 * -Math.sin(w) + z2 * -Math.sin(2 * w)
      ];
      const [nr, ni] = re(0, -alpha).map((value, index) => (index ? value : value - 1 + alpha));
      const [dr, di] = re(-2 * Math.cos(w0), 1 - alpha).map((value, index) =>
        index ? value : value + alpha
      );
      const expected = 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di));
      expect(Math.abs(levelAt(left, frequency) - expected)).toBeLessThan(0.01);
    }
  });

  it("taps a voice after its EQ, and the master with each block's frames", () => {
    mixer.apply([
      ...voice(source(RATE, i => (i % 100) / 100)),
      record(RECORD.TAP, 0),
      record(RECORD.PLAY, -1, [0], 256)
    ]);
    const [left] = blocks(4);
    const tapped = link.voiceTap(BLOCK);
    const master = link.masterBlocks(0, link.masterWritten());

    // Mono, (left + right) / 2, of the last block heard
    tapped.forEach((value, i) => expect(value).toBeCloseTo(left[3 * BLOCK + i] / 2, 6));
    expect(master.map(item => item.timeline)).toEqual([256, 384, 512, 640]);
    expect(master.map(item => item.frame)).toEqual([0, 128, 256, 384]);
    expect(master[2].channels[0]).toEqual(Float32Array.from(left.slice(256, 384)));
  });
});

describe('channels', () => {
  /** One frame of each channel, held: what a voice of them plays, left and right */
  const heard = values => {
    mixer.reset();
    context = 0;
    const frames = 256;
    const address = mixer.heap.alloc(frames * values.length * 4);
    const view = new Float32Array(mixer.memory.buffer, address, frames * values.length);
    for (let i = 0; i < frames; i++)
      values.forEach((value, c) => (view[i * values.length + c] = value));
    mixer.apply([
      ...voiceRecords(0, {
        start: 0,
        offset: 0,
        length: frames,
        duration: frames / RATE,
        muted: false,
        order: 0,
        gain: 1,
        pan: 0,
        fades: { in: 0, out: 0, inCurve: 'linear', outCurve: 'linear' },
        eq: null,
        solo: null
      }),
      sourceRecord(0, address, sourceChannels({ numberOfChannels: values.length }), frames, true),
      record(RECORD.PLAY, -1, [0], 0)
    ]);
    const [left, right] = blocks(1);
    return [left[64], right[64]];
  };

  it("down-mixes more than two channels to stereo as Web Audio's speaker rules do", () => {
    // Quad: L, R, SL, SR
    expect(heard([0.1, 0.2, 0.3, 0.4])).toEqual(
      [0.5 * (0.1 + 0.3), 0.5 * (0.2 + 0.4)].map(Math.fround)
    );
    // 5.1: L, R, C, LFE, SL, SR; the LFE left out
    const [l, r, c, lfe, sl, sr] = [0.1, 0.2, 0.3, 0.9, 0.4, 0.5].map(Math.fround);
    expect(lfe).toBeGreaterThan(0);
    expect(heard([l, r, c, lfe, sl, sr])).toEqual(
      [l + Math.SQRT1_2 * (c + sl), r + Math.SQRT1_2 * (c + sr)].map(Math.fround)
    );
    // No rule for three: its first two
    expect(heard([0.1, 0.2, 0.7])).toEqual([0.1, 0.2].map(Math.fround));
  });

  it('reads at most eight channels of a source; past that its first two', () => {
    expect(
      [1, 2, 6, 8, 9, 16].map(numberOfChannels => sourceChannels({ numberOfChannels }))
    ).toEqual([1, 2, 6, 8, 2, 2]);
  });
});

describe('memory', () => {
  it("asks no more than wasm32's 4 GiB, however much audio there is", () => {
    const memory = createMemory(8 * 2 ** 30);

    expect(memory.grow(0)).toBe(256);
    expect(() => memory.grow(65536 - 256)).not.toThrow();
    expect(memory.buffer.byteLength).toBe(MAX_MEMORY);
    expect(() => memory.grow(1)).toThrow(RangeError);
  });
});

describe('the ABI', () => {
  it('refuses a module built for another ABI (a stale cached file)', () => {
    // (module (import "env" "memory" (memory 256 256 shared)) (func (export "mx_abi") (result i32) i32.const 999))
    const stale = Uint8Array.from([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7f,
      0x02, 0x12, 0x01, 0x03, 0x65, 0x6e, 0x76, 0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 0x02,
      0x03, 0x80, 0x02, 0x80, 0x02, 0x03, 0x02, 0x01, 0x00, 0x07, 0x0a, 0x01, 0x06, 0x6d, 0x78,
      0x5f, 0x61, 0x62, 0x69, 0x00, 0x00, 0x0a, 0x07, 0x01, 0x05, 0x00, 0x41, 0xe7, 0x07, 0x0b
    ]);

    expect(() => createInstance(stale, createMemory(16 << 20))).toThrow(StaleModuleError);
  });
});
