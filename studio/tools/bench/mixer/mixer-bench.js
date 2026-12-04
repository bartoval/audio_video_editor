/**
 * The WASM mixer benchmark page: offline in a Worker (B.1), on the audio thread with the audio
 * already in memory (B.2), and with a producer worker writing the rings (B.3). The audio thread
 * is watched by tools/bench/probe-worklet.js, as in the native engine's benchmark.
 */
import { createMemory } from '../../../src/lib/audio/mixer/module.js';
import { RATE, fillRings, stemTable } from './plan.js';

const bytes = fetch(new URL('../../../src/lib/audio/mixer/mixer.wasm', import.meta.url)).then(
  response => response.arrayBuffer()
);

/** The whole project offline, in a Worker */
window.offlineBench = async options => {
  const worker = new Worker(new URL('./offline-worker.js', import.meta.url), { type: 'module' });
  const result = new Promise((resolve, reject) => {
    worker.onmessage = ({ data }) => resolve(data);
    worker.onerror = event => reject(new Error(event.message));
  });
  worker.postMessage({ bytes: await bytes, options });
  const data = await result;
  worker.terminate();
  return data;
};

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * `playSeconds` of playback from `from` seconds: late seconds (probe) and the mixer's busy time
 * @param {{ options: object, playSeconds: number, from?: number, producer?: boolean, outputGain?: number }} run
 *   outputGain: the level at the speakers (a headed run plays through them; the probe hears the
 *   mixer itself)
 */
window.realtimeBench = async ({
  options,
  playSeconds,
  from = 0,
  producer = false,
  outputGain = 1
}) => {
  const context = new AudioContext({ sampleRate: RATE, latencyHint: 'interactive' });
  await context.audioWorklet.addModule(new URL('./mixer-worklet.js', import.meta.url));
  await context.audioWorklet.addModule(new URL('../probe-worklet.js', import.meta.url));

  const memory = createMemory();
  const ringFrames = producer ? 1 << 17 : 1 << 18;
  const mixer = new AudioWorkletNode(context, 'wasm-mixer', {
    numberOfInputs: 0,
    outputChannelCount: [2],
    processorOptions: { bytes: await bytes, memory, options, ringFrames }
  });

  const stats = [];
  const setup = await new Promise(resolve => {
    mixer.port.onmessage = ({ data }) => {
      if (data.rings) resolve(data);
      else stats.push(data);
    };
  });
  const fromFrame = Math.round(from * RATE);

  // The audio: already in memory, or written ahead of the playhead by a producer worker
  let worker = null;
  const producerStats = [];
  if (producer) {
    worker = new Worker(new URL('./producer-worker.js', import.meta.url), { type: 'module' });
    const ready = new Promise(resolve => {
      worker.onmessage = ({ data }) => (data.ready ? resolve() : producerStats.push(data));
    });
    worker.postMessage({
      memory,
      rings: setup.rings,
      statusAddress: setup.statusAddress,
      ringFrames,
      from: fromFrame
    });
    await ready;
  } else {
    const tables = [0, 1, 2, 3].map(stem => stemTable(stem, ringFrames));
    fillRings(memory, setup.rings, ringFrames, tables);
  }

  const probe = new AudioWorkletNode(context, 'bench-probe');
  const silent = context.createGain();
  silent.gain.value = 0;
  probe.connect(silent).connect(context.destination);
  const speakers = context.createGain();
  speakers.gain.value = outputGain;
  mixer.connect(speakers).connect(context.destination);
  mixer.connect(probe);
  const ticks = [];
  probe.port.onmessage = ({ data }) => {
    if (!('firstSound' in data)) ticks.push(data);
  };

  await context.resume();
  mixer.port.postMessage({ start: fromFrame });
  await wait(playSeconds * 1000);
  const { baseLatency, outputLatency } = context;
  mixer.disconnect();
  worker?.terminate();
  await context.close();

  // Each second of audio against the wall clock: a second that took over 1.05 s ran late
  const seconds = ticks.slice(2).map((tick, index) => ({
    audio: (tick.frame - ticks[index + 1].frame) / RATE,
    wall: (tick.wall - ticks[index + 1].wall) / 1000
  }));
  const audio = seconds.reduce((sum, second) => sum + second.audio, 0);
  const wall = seconds.reduce((sum, second) => sum + second.wall, 0);
  const measured = stats.slice(1);
  const budgetMs = (128 / RATE) * 1000;
  const shares = measured.map(stat => stat.busyMs / (stat.blocks ? 375 * budgetMs : 1));
  const producerMs = producerStats.slice(1).map(stat => stat.busyMs);

  return {
    clock: setup.clock,
    setupMs: setup.setupMs,
    lateSeconds: seconds.filter(second => second.wall > second.audio * 1.05).length,
    measuredSeconds: seconds.length,
    behindMs: (wall - audio) * 1000,
    busyShare: shares.reduce((sum, share) => sum + share, 0) / (shares.length || 1),
    busyShareWorst: Math.max(0, ...shares),
    worstBlockMs: Math.max(0, ...measured.map(stat => stat.worstMs)),
    underruns: stats.at(-1)?.underruns ?? 0,
    producerMsPerSecond: producerMs.length
      ? producerMs.reduce((sum, value) => sum + value, 0) / producerMs.length
      : null,
    baseLatency,
    outputLatency
  };
};
