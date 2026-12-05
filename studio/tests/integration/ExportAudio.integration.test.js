/**
 * The export (ADR 022) through the app's export service and audio engine: Archive the render's
 * own bits (and what plays live); 24 and 16 bits within 1.5 LSB of it, dithered, the same bytes
 * twice; 44.1 kHz its length and an impulse where it should be; stems that add up to Master's
 * input, through Master's chain alone or not; a report equal to `measure()`, out of spec for
 * each reason on a file made for it; Match target on three songs; an export stopped at each
 * stage leaves no file; its speed. What the checks measure goes to
 * .visual/measures/export-<browser>.json.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { commands, server, userEvent } from 'vitest/browser';
import { createProject, createProjectStore } from '../../src/project';
import { MASTER } from '../../src/project/buses';
import { mix } from '../../src/project/mix';
import { stemMix, stemsOf } from '../../src/project/mixStems';
import { PROJECT_RATE, decode } from '../../src/lib/audio/engine';
import audioEngine from '../../src/services/audioEngine';
import { exportAudio } from '../../src/services/local/LocalExport';
import { storeLibrary } from './conformedLibrary';

const RATE = PROJECT_RATE;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const measures = {};
afterAll(() =>
  commands.writeFile(
    `.visual/measures/export-${server.browser}.json`,
    JSON.stringify(measures, null, 2)
  )
);

let seed = 9;
const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
const sine = (frequency, i) => Math.sin((2 * Math.PI * frequency * i) / RATE);
const stereo = (seconds, sample) => {
  const buffer = new AudioBuffer({ length: seconds * RATE, numberOfChannels: 2, sampleRate: RATE });
  for (let channel = 0; channel < 2; channel++) {
    buffer.getChannelData(channel).forEach((_, i, data) => (data[i] = sample(i, channel)));
  }
  return buffer;
};
/** A burst every `every` seconds: `size` at its start, gone in a few ms */
const bursts = (i, every, size) => {
  const since = i % Math.round(every * RATE);
  return size * Math.exp(-since / (0.001 * RATE)) * sine(1000, since);
};
const LIBRARY = {
  'export-tone.wav': stereo(4, i => 0.3 * sine(440, i)),
  'export-voice.wav': stereo(4, (i, c) => 0.25 * sine(180 + 60 * c, i) + 0.05 * (2 * random() - 1)),
  'export-bass.wav': stereo(4, i => 0.3 * sine(80, i)),
  'export-impulse.wav': stereo(1, i => (i === 12000 ? 0.5 : 0)),
  // About −14 LUFS, a click every half second near full scale: its true peak is over −1 dBTP
  'export-clicks.wav': stereo(4, i => 0.2 * sine(1000, i) + (i % 24000 === 100 ? 0.85 : 0)),
  // For Match target: quiet, with peaks the limiter catches; loud; and dynamic, a quiet bed under
  // bursts near full scale twice a second
  'export-quiet.wav': stereo(
    6,
    (i, c) => 0.05 * sine(220, i) + 0.05 * sine(330 + 110 * c, i) + bursts(i, 0.25, 0.35)
  ),
  'export-loud.wav': stereo(6, i => 0.15 * sine(100, i) + 0.15 * sine(1000, i)),
  'export-dynamic.wav': stereo(6, i => 0.02 * sine(300, i) + bursts(i, 0.5, 0.9))
};
const SECONDS = Object.fromEntries(
  Object.entries(LIBRARY).map(([id, buffer]) => [id, buffer.duration])
);

/**
 * A project made by commands: clips [id, audio, start], then `edits`
 * @param {Array<[string, string, number?]>} clips
 * @param {Array<Record<string, any>>} [edits]
 */
function projectOf(clips, edits = []) {
  const store = createProjectStore({ ...createProject(), edgeFades: false, rows: [{ id: 'r' }] });
  const run = command => {
    const result = store.execute(command);
    if (!result.ok) throw new Error(result.error);
  };
  for (const [id, audioId, start = 0] of clips) {
    run({
      type: 'clip.add',
      clip: { id, rowId: 'r', audioId, start, source: { start: 0, end: SECONDS[audioId] } }
    });
  }
  edits.forEach(run);
  return { store, run, project: store.getProject() };
}

/**
 * Drums → Music → Master, Vox (a compressor) → Master sending before its fader to Verb (a
 * return), Music sending after its fader to Verb, the bass sending there too; the impulse
 * straight to Master
 */
const ROUTED_CLIPS = [
  ['tone', 'export-tone.wav'],
  ['voice', 'export-voice.wav'],
  ['bass', 'export-bass.wav'],
  ['impulse', 'export-impulse.wav', 0.5]
];
const ROUTED = [
  { type: 'bus.add', bus: { id: 'music', name: 'Music', gain: 0.8, pan: -0.2 } },
  { type: 'bus.add', bus: { id: 'drums', name: 'Drums', output: 'music' } },
  { type: 'bus.add', bus: { id: 'vox', name: 'Vox' } },
  { type: 'bus.add', bus: { id: 'verb', name: 'Verb', kind: 'return', gain: 0.7 } },
  { type: 'clip.setOutput', clipId: 'tone', output: 'drums' },
  { type: 'clip.setOutput', clipId: 'bass', output: 'music' },
  { type: 'clip.setOutput', clipId: 'voice', output: 'vox' },
  { type: 'bus.addInsert', busId: 'vox', insert: { id: 'c', type: 'compressor' } },
  { type: 'bus.setInsert', busId: 'vox', insertId: 'c', values: { threshold: -30, ratio: 6 } },
  { type: 'bus.addInsert', busId: 'music', insert: { id: 'e', type: 'eq' } },
  { type: 'bus.setSend', busId: 'vox', to: 'verb', gain: -6, pre: true },
  { type: 'bus.setSend', busId: 'music', to: 'verb', gain: -12 },
  { type: 'clip.setSend', clipId: 'bass', to: 'verb', gain: -10 },
  { type: 'bus.addInsert', busId: 'verb', insert: { id: 'd', type: 'deesser' } }
];

/** Master's limiter on, driven `gain` dB */
const limiter = gain => ({
  type: 'bus.setInsert',
  busId: MASTER,
  insertId: 'master-limiter',
  values: { on: true, gain }
});

/** A WAV file's format and samples, interleaved: floats, or the integers written */
async function readWav(url) {
  const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
  const view = new DataView(bytes.buffer);
  const bits = view.getUint16(34, true);
  const channels = view.getUint16(22, true);
  const count = view.getUint32(40, true) / (bits / 8);
  const samples =
    bits === 32
      ? new Float32Array(bytes.buffer, 44, count)
      : bits === 16
        ? Int32Array.from(new Int16Array(bytes.buffer, 44, count))
        : Int32Array.from({ length: count }, (_, i) => {
            const at = 44 + i * 3;
            const value = bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16);
            return value & 0x800000 ? value - 0x1000000 : value;
          });
  return {
    bytes,
    tag: view.getUint16(20, true),
    channels,
    sampleRate: view.getUint32(24, true),
    bits,
    frames: count / channels,
    samples
  };
}

/** One channel of interleaved samples */
const channelOf = (samples, channel) => samples.filter((_, i) => i % 2 === channel);
const largest = values => values.reduce((most, value) => Math.max(most, Math.abs(value)), 0);

/** The files this tab's exports left in OPFS */
async function exportedFiles() {
  const root = await navigator.storage.getDirectory();
  const exports = await root.getDirectoryHandle('exports').catch(() => null);
  if (!exports) return [];
  const names = [];
  for await (const [tab, folder] of exports.entries()) {
    if (folder.kind !== 'directory') names.push(tab);
    else for await (const name of folder.keys()) names.push(`${tab}/${name}`);
  }
  return names;
}

/** The engine's clips ready to play */
const ready = ids =>
  new Promise(resolve => {
    const check = status => {
      if (!ids.every(id => status.clips[id]?.state === 'ready')) return;
      unsubscribe();
      resolve();
    };
    const unsubscribe = audioEngine.status.subscribe(check);
    check(audioEngine.status.get());
  });

beforeAll(async () => {
  await userEvent.click(document.body);
  await storeLibrary('export', LIBRARY);
});

afterEach(async () => {
  audioEngine.setLoop(null);
  await wait(50);
});

describe('formats', () => {
  it('writes Archive as the render, bit for bit, and as it plays live', async () => {
    const { project } = projectOf(ROUTED_CLIPS, [...ROUTED, limiter(12)]);
    const range = { start: 0, end: 2 };
    const render = await audioEngine.renderOffline(mix(project), range);
    const { files } = await exportAudio({ project, preset: 'archive', range });
    const file = await readWav(files[0].url);

    expect(file).toMatchObject({ tag: 3, bits: 32, channels: 2, sampleRate: RATE, frames: 96000 });
    expect(channelOf(file.samples, 0)).toEqual(render.getChannelData(0));
    expect(channelOf(file.samples, 1)).toEqual(render.getChannelData(1));

    // Played live from the range's start, captured: the same samples
    audioEngine.setMix(mix(project));
    await ready(['tone', 'voice', 'bass', 'impulse']);
    const capture = audioEngine.tap(MASTER, 'capture');
    await capture.start();
    audioEngine.play(0);
    await wait(900);
    const recording = await capture.stop();
    audioEngine.pause(0);
    const left = channelOf(file.samples, 0);
    const blocks = recording.blocks.filter(block => block.timeline !== null).slice(0, -4);
    for (const block of blocks) {
      expect(block.channels[0]).toEqual(left.subarray(block.timeline, block.timeline + 128));
    }
    expect(blocks.length).toBeGreaterThan(200);
  });

  it('writes 24 and 16 bits within 1.5 LSB of the render, dithered, the same bytes twice', async () => {
    const { project } = projectOf(ROUTED_CLIPS, ROUTED);
    const range = { start: 0.25, end: 2.25 };
    const render = await audioEngine.renderOffline(mix(project), range);
    const float = [render.getChannelData(0), render.getChannelData(1)];

    for (const bits of [24, 16]) {
      const format = { bits, sampleRate: RATE };
      const once = await readWav(
        (await exportAudio({ project, preset: 'custom', format, range })).files[0].url
      );
      const twice = await readWav(
        (await exportAudio({ project, preset: 'custom', format, range })).files[0].url
      );
      const scale = 2 ** (bits - 1);
      const errors = Array.from(
        once.samples,
        (value, i) => value - float[i % 2][Math.floor(i / 2)] * scale
      );
      const mean = errors.reduce((sum, error) => sum + error, 0) / errors.length;
      const variance = errors.reduce((sum, error) => sum + (error - mean) ** 2, 0) / errors.length;
      measures[`pcm${bits}`] = { largestLsb: largest(errors), mean, variance };

      expect(once).toMatchObject({ tag: 1, bits, frames: 96000 });
      expect(largest(errors)).toBeLessThan(1.5);
      expect(Math.abs(mean)).toBeLessThan(0.01);
      expect(variance).toBeCloseTo(0.25, 1);
      expect(twice.bytes).toEqual(once.bytes);

      // The browser reads the file as written (Chromium scales 16-bit positives by 1/32767)
      const decoded = (await decode(new Blob([once.bytes], { type: 'audio/wav' }))).getChannelData(
        0
      );
      const written = channelOf(once.samples, 0);
      expect(largest(decoded.map((value, i) => value - written[i] / scale))).toBeLessThanOrEqual(
        1 / scale
      );
    }
  });

  it('writes 44.1 kHz: round(n × 44100 / 48000) frames, an impulse where it lands', async () => {
    // The impulse at 48 kHz frame 4800 + 12000: frame 15435 at 44.1 kHz
    const { project } = projectOf([['impulse', 'export-impulse.wav', 0.1]]);
    const range = { start: 0, end: 1 };
    const { files } = await exportAudio({
      project,
      preset: 'custom',
      format: { bits: 32, sampleRate: 44100 },
      range
    });
    const file = await readWav(files[0].url);
    const left = channelOf(file.samples, 0);
    let at = 0;
    left.forEach((value, i) => (at = Math.abs(value) > Math.abs(left[at]) ? i : at));
    measures.impulse = { at, value: left[at], before: left[at - 1], after: left[at + 1] };

    expect(file).toMatchObject({ sampleRate: 44100, frames: Math.round((48000 * 44100) / 48000) });
    // Centred on its frame, the band above 22.05 kHz gone from it
    expect(at).toBe(15435);
    expect(left[at]).toBeGreaterThan(0.4);
    expect(left[at - 1]).toBeCloseTo(left[at + 1], 7);

    // The CD preset: 16 bits after resampling
    const cd = await exportAudio({ project, preset: 'cd', range: { start: 0, end: 0.3 } });
    expect(await readWav(cd.files[0].url)).toMatchObject({
      sampleRate: 44100,
      bits: 16,
      frames: Math.round((14400 * 44100) / 48000)
    });
  });
});

describe('stems', () => {
  it('add up to the mix at Master, Master transparent: nested buses, sends and a return', async () => {
    const { project } = projectOf(ROUTED_CLIPS, ROUTED);
    const range = { start: 0, end: 2 };
    const full = await audioEngine.renderOffline(mix(project), range);
    const stems = stemsOf(mix(project));
    const sum = [new Float32Array(full.length), new Float32Array(full.length)];
    for (const stem of stems) {
      const rendered = await audioEngine.renderOffline(mix(project), { ...range, target: stem });
      for (const channel of [0, 1]) {
        rendered.getChannelData(channel).forEach((value, i) => (sum[channel][i] += value));
      }
    }
    const difference = Math.max(
      ...[0, 1].map(channel =>
        largest(full.getChannelData(channel).map((value, i) => value - sum[channel][i]))
      )
    );
    measures.stemsSumDifference = difference;

    expect(stems.map(stem => stem.bus)).toEqual(['music', 'vox', 'verb', null]);
    expect(largest(full.getChannelData(0))).toBeGreaterThan(0.1);
    expect(difference).toBeLessThan(1e-6);
  });

  it("passes each stem through Master's chain alone, its latency left out", async () => {
    const { project } = projectOf(ROUTED_CLIPS, [
      ...ROUTED,
      { type: 'bus.setGain', busId: MASTER, gain: 0.5 },
      limiter(0)
    ]);
    const range = { start: 0, end: 2 };
    const [vox] = stemsOf(mix(project)).filter(stem => stem.bus === 'vox');
    const off = await audioEngine.renderOffline(mix(project), { ...range, target: vox });
    const on = await audioEngine.renderOffline(mix(project), {
      ...range,
      target: vox,
      masterChain: true
    });

    // Under its ceiling the limiter passes it as it is: Master's fader alone
    expect(on.length).toBe(off.length);
    expect(
      largest(on.getChannelData(0).map((value, i) => value - 0.5 * off.getChannelData(0)[i]))
    ).toBeLessThan(1e-7);

    // Driven, it limits each stem apart: the stems no longer add up to the mix
    const driven = projectOf(ROUTED_CLIPS, [...ROUTED, limiter(18)]).project;
    const mixed = await audioEngine.renderOffline(mix(driven), range);
    const sum = new Float32Array(mixed.length);
    for (const stem of stemsOf(mix(driven))) {
      const rendered = await audioEngine.renderOffline(mix(driven), {
        ...range,
        target: stem,
        masterChain: true
      });
      rendered.getChannelData(0).forEach((value, i) => (sum[i] += value));
    }
    measures.limitedStemsSumPeak = largest(sum);
    measures.limitedMixPeak = largest(mixed.getChannelData(0));
    expect(largest(sum)).toBeGreaterThan(largest(mixed.getChannelData(0)) * 1.2);
  });

  it('exports a file a stem, with a report each; a muted bus has none', async () => {
    const { project } = projectOf(ROUTED_CLIPS, [
      ...ROUTED,
      { type: 'bus.setMuted', busId: 'music', muted: true }
    ]);
    const range = { start: 0, end: 2 };
    const { files } = await exportAudio({
      project,
      what: 'stems',
      preset: 'streaming',
      range,
      name: 'Song'
    });

    expect(files.map(file => file.filename)).toEqual([
      'Song - Vox.wav',
      'Song - Verb.wav',
      'Song - Direct.wav'
    ]);
    for (const file of files) {
      expect(await readWav(file.url)).toMatchObject({ bits: 24, sampleRate: RATE, frames: 96000 });
      // Held to the true peak only: none is near the mix's loudness target
      expect(file.report.outOfSpec).toEqual([]);
    }
    expect(await exportedFiles()).toHaveLength(3);
  });
});

describe('the report', () => {
  it("gives the numbers `measure()` gives on the same range, the mix's and a stem's", async () => {
    const { project } = projectOf(ROUTED_CLIPS, [...ROUTED, limiter(6)]);
    const range = { start: 0.5, end: 3.5 };
    const [{ report }] = (await exportAudio({ project, preset: 'cd', range })).files;
    const measured = await audioEngine.measure(mix(project), range);

    expect(report).toMatchObject({
      integrated: measured.integrated,
      range: measured.range,
      truePeak: measured.truePeak,
      measuredAt: RATE,
      frames: Math.round((144000 * 44100) / 48000)
    });
    measures.report = report;

    const stems = await exportAudio({ project, what: 'stems', preset: 'archive', range });
    const [vox] = stemsOf(mix(project)).filter(stem => stem.bus === 'vox');
    const voxMeasured = await audioEngine.measure(stemMix(mix(project), vox), range);
    expect(stems.files[1].report).toMatchObject({
      name: 'Vox',
      integrated: voxMeasured.integrated,
      truePeak: voxMeasured.truePeak
    });
  });

  it('says why a file is out of spec, each reason on a file made for it', async () => {
    const range = { start: 0, end: 4 };
    const reasons = async (clips, edits, options) =>
      (await exportAudio({ project: projectOf(clips, edits).project, range, ...options })).files[0]
        .report;

    const clicks = await reasons([['clicks', 'export-clicks.wav']], [], { preset: 'streaming' });
    expect(clicks.outOfSpec).toEqual(['true-peak-over']);
    const loud = await reasons(
      [['tone', 'export-tone.wav']],
      [{ type: 'clip.setGain', clipId: 'tone', gain: 2.5 }],
      { preset: 'streaming' }
    );
    expect(loud.outOfSpec).toEqual(['too-loud']);
    const quiet = await reasons(
      [['tone', 'export-tone.wav']],
      [{ type: 'clip.setGain', clipId: 'tone', gain: 0.1 }],
      { preset: 'broadcast' }
    );
    expect(quiet.outOfSpec).toEqual(['too-quiet']);
    const clipped = await reasons(
      [['tone', 'export-tone.wav']],
      [{ type: 'clip.setGain', clipId: 'tone', gain: 3.9 }],
      { preset: 'cd' }
    );
    expect(clipped.outOfSpec).toEqual(['clipped']);
    expect(clipped.clipped).toBeGreaterThan(1000);
    expect(clipped.samplePeak).toBe(0);
    measures.outOfSpec = { clicks, loud, quiet, clipped };
  });
});

describe('Match target', () => {
  const range = { start: 0, end: 6 };

  it.each([
    ['a quiet song up to −14', 'export-quiet.wav', -14],
    ['a loud one down to −23', 'export-loud.wav', -23]
  ])(
    'brings %s within 0.1 LU, its true peak at the ceiling at most',
    async (_, audioId, target) => {
      const { store, run, project } = projectOf([['song', audioId]]);
      const result = await audioEngine.matchTarget(mix(project), { target, range });
      measures[`match${target}`] = result;

      expect(result.reached).toBe(true);
      expect(Math.abs(result.loudness - target)).toBeLessThanOrEqual(0.1);
      expect(result.truePeak).toBeLessThanOrEqual(-1 + 0.01);
      // Nothing changed until the caller applies it: one command, one undo step
      expect(store.getProject()).toBe(project);
      run({
        type: 'bus.setInsert',
        busId: MASTER,
        insertId: 'master-limiter',
        values: { on: true, gain: result.gain }
      });
      expect((await audioEngine.measure(mix(store.getProject()), range)).integrated).toBe(
        result.loudness
      );
      store.undo();
      expect(store.getProject()).toEqual(project);
    },
    30000
  );

  it('stops a dynamic song at the reduction allowed, and says how far it got', async () => {
    const { project } = projectOf([['song', 'export-dynamic.wav']]);
    const result = await audioEngine.matchTarget(mix(project), { target: -14, range });
    measures.matchDynamic = result;

    expect(result).toMatchObject({ reached: false, shortfall: 'reduction' });
    expect(result.reduction).toBeLessThanOrEqual(6);
    expect(result.loudness).toBeLessThan(-14);
    expect(result.truePeak).toBeLessThanOrEqual(-1 + 0.01);
  }, 30000);
});

describe('the job', () => {
  it('refuses what it cannot write before anything renders: over 4 GB, no stem, a format', async () => {
    const { project } = projectOf([['tone', 'export-tone.wav']]);

    // 24-bit stereo: 4 GB is about four hours
    await expect(
      exportAudio({ project, preset: 'streaming', range: { start: 0, end: 15000 }, name: 'Long' })
    ).rejects.toThrow('"Long.wav" would be over 4 GB');
    // Its one clip muted: nothing reaches Master
    const silent = projectOf(
      [['tone', 'export-tone.wav']],
      [{ type: 'clip.setMuted', clipId: 'tone', muted: true }]
    ).project;
    await expect(
      exportAudio({ project: silent, what: 'stems', range: { start: 0, end: 1 } })
    ).rejects.toThrow('Nothing reaches Master');
    await expect(
      exportAudio({
        project,
        preset: 'custom',
        format: { bits: 24, sampleRate: 96000 },
        range: { start: 0, end: 1 }
      })
    ).rejects.toThrow('the sample rate must be 48000 or 44100 Hz');
    expect(await exportedFiles()).toEqual([]);
  });

  it('names each file once, as a file system takes it', async () => {
    const { project } = projectOf(
      [
        ['tone', 'export-tone.wav'],
        ['bass', 'export-bass.wav']
      ],
      [
        { type: 'bus.add', bus: { id: 'a', name: 'Keys/Pads' } },
        { type: 'bus.add', bus: { id: 'b', name: 'Keys/Pads' } },
        { type: 'clip.setOutput', clipId: 'tone', output: 'a' },
        { type: 'clip.setOutput', clipId: 'bass', output: 'b' }
      ]
    );
    const { files } = await exportAudio({
      project,
      what: 'stems',
      range: { start: 0, end: 0.5 },
      name: 'Song'
    });

    expect(files.map(file => file.filename)).toEqual([
      'Song - Keys-Pads.wav',
      'Song - Keys-Pads (2).wav'
    ]);
  });

  it('leaves no file when stopped, at each stage', async () => {
    const { project } = projectOf(ROUTED_CLIPS, ROUTED);
    const range = { start: 0, end: 3 };
    /** An export stopped when `when` says, from its progress */
    const stopped = async (when, options) => {
      const controller = new AbortController();
      const exporting = exportAudio({
        project,
        range,
        signal: controller.signal,
        onProgress: progress => when(progress) && controller.abort(new Error('stopped')),
        ...options
      });
      await expect(exporting).rejects.toThrow('stopped');
      expect(await exportedFiles()).toEqual([]);
    };

    // Before it starts
    const controller = new AbortController();
    controller.abort(new Error('stopped'));
    await expect(exportAudio({ project, range, signal: controller.signal })).rejects.toThrow(
      'stopped'
    );
    expect(await exportedFiles()).toEqual([]);
    // In its first piece; in the second stem; resampling; after the last piece
    await stopped(({ progress }) => progress > 0, { preset: 'archive' });
    await stopped(({ file }) => file === 1, { what: 'stems', preset: 'streaming' });
    await stopped(({ progress }) => progress > 0.5, { preset: 'cd' });
    await stopped(({ progress, file, files }) => progress === 1 && file === files - 1, {
      what: 'stems',
      preset: 'archive'
    });

    // Match target, stopped while it measures
    const matching = new AbortController();
    const match = audioEngine.matchTarget(mix(project), {
      target: -14,
      range,
      signal: matching.signal
    });
    setTimeout(() => matching.abort(new Error('stopped')), 20);
    await expect(match).rejects.toThrow('stopped');
  }, 30000);

  it('measures its speed: the mix and its stems, as a multiple of real time', async () => {
    // Twenty seconds: each clip five times over, one after another
    const clips = ROUTED_CLIPS.flatMap(([id, audioId]) =>
      [0, 1, 2, 3, 4].map(time => [`${id}${time}`, audioId, time * 4])
    );
    const edits = ROUTED.flatMap(command =>
      'clipId' in command
        ? [0, 1, 2, 3, 4].map(time => ({ ...command, clipId: `${command.clipId}${time}` }))
        : [command]
    );
    const { project } = projectOf(clips, edits);
    const range = { start: 0, end: 20 };
    const speed = {};
    for (const [what, preset] of [
      ['mix', 'archive'],
      ['mix', 'cd'],
      ['stems', 'streaming']
    ]) {
      const start = performance.now();
      const { files } = await exportAudio({ project, what, preset, range });
      speed[`${what}-${preset}`] = {
        files: files.length,
        timesRealTime: range.end / ((performance.now() - start) / 1000)
      };
    }
    measures.speed = speed;

    expect(speed['mix-archive'].timesRealTime).toBeGreaterThan(1);
  }, 60000);
});
