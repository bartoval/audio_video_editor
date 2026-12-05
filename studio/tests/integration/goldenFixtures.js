/**
 * The golden renders' fixtures (ADR 015, section 5): a library made in the test, projects that
 * use it and what a snapshot keeps of a render. Shared by both engines' goldens and their check
 * in other browsers.
 */
import { createClip } from '../../src/project';
import { createEq } from '../../src/project/eq';
import { createCompressor, createDeesser, createGate } from '../../src/project/dynamics';
import { createBus, createInsert, createMaster } from '../../src/project/buses';
import { PROJECT_RATE } from '../../src/lib/audio/engine';

const RATE = PROJECT_RATE;

/** Same numbers on every run: a linear congruential generator */
const seeded = seed => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

/**
 * A library file made in the test, already decoded at the mix rate
 * @param {number} channels
 * @param {number} seconds
 * @param {(channel: number, index: number) => number} sample
 */
const makeAudio = (channels, seconds, sample) => {
  const buffer = new AudioBuffer({
    length: Math.round(seconds * RATE),
    numberOfChannels: channels,
    sampleRate: RATE
  });
  for (let channel = 0; channel < channels; channel++) {
    const data = buffer.getChannelData(channel);
    for (let index = 0; index < data.length; index++) data[index] = sample(channel, index);
  }
  return buffer;
};

const noise = seeded(7);
export const LIBRARY = {
  'sine.wav': makeAudio(1, 2, (_, index) => 0.5 * Math.sin((2 * Math.PI * 440 * index) / RATE)),
  'noise.wav': makeAudio(2, 2, () => noise() * 0.6 - 0.3),
  // A one-sample click every 0.25 s: placement errors show as moved clicks
  'clicks.wav': makeAudio(2, 2, (channel, index) =>
    index % (RATE / 4) === 0 ? (channel ? -0.9 : 0.9) : 0
  ),
  // More than two channels, down-mixed to stereo by Web Audio's rules: a tone per channel, so each
  // coefficient shows (5.1's LFE at 60 Hz is left out; three channels keep their first two)
  ...Object.fromEntries(
    [
      ['quad.wav', [200, 300, 500, 700]],
      ['six.wav', [200, 300, 400, 60, 500, 700]],
      ['three.wav', [200, 300, 400]]
    ].map(([name, tones]) => [
      name,
      makeAudio(
        tones.length,
        2,
        (channel, index) => 0.2 * Math.sin((2 * Math.PI * tones[channel] * index) / RATE)
      )
    ])
  )
};

/** What the snapshot keeps of a mix */
export const digest = async mix => {
  const channels = Array.from({ length: mix.numberOfChannels }, (_, index) =>
    mix.getChannelData(index)
  );
  const samples = new Float32Array(mix.length * channels.length);
  channels.forEach((data, index) => samples.set(data, index * mix.length));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', samples));
  const peak = samples.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
  const rms = Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);

  return {
    sha256: Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join(''),
    length: mix.length,
    channels: mix.numberOfChannels,
    peak: Number(peak.toFixed(6)),
    rms: Number(rms.toFixed(6))
  };
};

const project = clips => ({
  version: 4,
  edgeFades: true,
  video: null,
  bpm: 120,
  rows: [{ id: 'r' }],
  clips: Object.fromEntries(
    clips.map((clip, index) => [`c${index}`, createClip({ id: `c${index}`, rowId: 'r', ...clip })])
  ),
  markers: []
});

const eq = {
  ...createEq(),
  bands: [
    { type: 'highpass', frequency: 120, gain: 0, q: 0.71, on: true, slope: 24 },
    { type: 'peaking', frequency: 1000, gain: 6, q: 2, on: true },
    { type: 'notch', frequency: 3000, gain: 0, q: 4, on: true },
    { type: 'highshelf', frequency: 8000, gain: -9, q: 0.71, on: true }
  ]
};

export const FIXTURES = {
  placement: project([
    { audioId: 'sine.wav', start: 0, source: { start: 0, end: 1 } },
    { audioId: 'noise.wav', start: 0.5, source: { start: 0.3, end: 1.1 } },
    // Between two samples
    { audioId: 'clicks.wav', start: 0.25 + 0.5 / RATE, source: { start: 0.1, end: 1.6 } },
    { audioId: 'noise.wav', start: 1, source: { start: 0, end: 1 }, muted: true }
  ]),
  'gain and pan': project([
    { audioId: 'sine.wav', start: 0, source: { start: 0, end: 0.5 }, gain: 0.5, pan: 0.25 },
    { audioId: 'sine.wav', start: 0.5, source: { start: 0, end: 0.5 }, gain: 1.5, pan: -0.8 },
    { audioId: 'noise.wav', start: 1, source: { start: 0, end: 0.5 }, pan: 0.25 },
    { audioId: 'noise.wav', start: 1.5, source: { start: 0, end: 0.5 }, gain: 0.7, pan: -0.8 },
    { audioId: 'clicks.wav', start: 0, source: { start: 0, end: 2 }, pan: 1 }
  ]),
  fades: project(
    ['linear', 'log', 's'].map((curve, index) => ({
      audioId: 'noise.wav',
      start: index * 0.7,
      source: { start: 0, end: 1 },
      fadeIn: 0.2,
      fadeOut: 0.35,
      fadeInCurve: curve,
      fadeOutCurve: curve
    }))
  ),
  eq: project([
    { audioId: 'noise.wav', start: 0, source: { start: 0, end: 1.5 }, eq },
    { audioId: 'clicks.wav', start: 0.1, source: { start: 0, end: 1.5 }, eq, pan: 0.25 }
  ]),
  channels: project([
    { audioId: 'six.wav', start: 0, source: { start: 0, end: 1 }, gain: 0.8, pan: 0.3 },
    { audioId: 'quad.wav', start: 0.5, source: { start: 0, end: 1 }, pan: -0.5 },
    { audioId: 'three.wav', start: 1, source: { start: 0, end: 1 } }
  ]),
  // Gate, compressor after and before the EQ, de-esser (ADR 024)
  dynamics: project([
    {
      audioId: 'noise.wav',
      start: 0,
      source: { start: 0, end: 1.5 },
      eq,
      gate: { ...createGate(), threshold: -20, depth: -30, hold: 10 },
      compressor: { ...createCompressor(), threshold: -24, ratio: 4, makeup: 3 },
      deesser: { ...createDeesser(), frequency: 4000, amount: 9 }
    },
    {
      audioId: 'sine.wav',
      start: 0.3,
      source: { start: 0, end: 1.5 },
      eq,
      compressor: {
        ...createCompressor(),
        threshold: -30,
        ratio: 8,
        knee: 0,
        attack: 1,
        release: 50,
        makeup: 6,
        place: 'beforeEq'
      }
    },
    {
      audioId: 'clicks.wav',
      start: 0.6,
      source: { start: 0, end: 1.5 },
      pan: -0.4,
      gate: { ...createGate(), threshold: -35, depth: -80, attack: 0.05, hold: 0, release: 5 }
    }
  ]),
  // Buses (ADR 028): nested, a return fed before and after a fader, an effect of each kind,
  // Master's limiter driven into its ceiling
  buses: {
    ...project([
      {
        audioId: 'noise.wav',
        start: 0,
        source: { start: 0, end: 1.5 },
        output: 'drums',
        sends: [{ to: 'verb', gain: -9 }]
      },
      {
        audioId: 'sine.wav',
        start: 0.25,
        source: { start: 0, end: 1.5 },
        output: 'music',
        pan: 0.3
      },
      { audioId: 'clicks.wav', start: 0.5, source: { start: 0, end: 1.5 }, output: 'drums' }
    ]),
    buses: [
      createBus({
        id: 'drums',
        name: 'Drums',
        output: 'group',
        gain: 1.2,
        inserts: [{ ...createInsert('gate', 'g'), threshold: -30, depth: -40 }],
        sends: [{ to: 'verb', gain: -6, pre: true }]
      }),
      createBus({
        id: 'music',
        name: 'Music',
        output: 'group',
        pan: -0.4,
        inserts: [{ ...createInsert('eq', 'e'), bands: eq.bands }]
      }),
      createBus({
        id: 'group',
        name: 'Group',
        inserts: [{ ...createInsert('compressor', 'c'), threshold: -20, ratio: 4, makeup: 2 }]
      }),
      createBus({
        id: 'verb',
        name: 'Verb',
        kind: 'return',
        gain: 0.6,
        inserts: [createInsert('deesser', 'd')]
      }),
      {
        ...createMaster(),
        inserts: createMaster().inserts.map(insert =>
          insert.type === 'limiter' ? { ...insert, on: true, gain: 9 } : insert
        )
      }
    ]
  },
  // Lanes (ADR 027), in seconds of the library audio: a range's plateau, moving, held and
  // switched values, a slot that is off switched on by its lane, values held at their range's end
  automation: project([
    {
      audioId: 'noise.wav',
      start: 0,
      source: { start: 0.25, end: 1.75 },
      eq,
      gate: { ...createGate(), on: false, threshold: -20, depth: -30, hold: 10 },
      compressor: { ...createCompressor(), threshold: -24, ratio: 4 },
      deesser: { ...createDeesser(), frequency: 4000, amount: 9 },
      automation: {
        gain: [
          [0.43, 0],
          [0.45, -6],
          [0.85, -6],
          [0.87, 0]
        ],
        pan: [
          [0.25, -0.5],
          [1.75, 0.5]
        ],
        'gate.on': [
          [0.54, 0],
          [0.55, 1],
          [1.15, 0]
        ],
        'eq.on': [
          [0.94, 1],
          [0.95, 0],
          [1.35, 1]
        ],
        'compressor.threshold': [
          [0.25, 0],
          [1.75, -12]
        ],
        'compressor.makeup': [
          [0.75, 0],
          [1.25, 6]
        ],
        'deesser.frequency': [
          [0.45, 0],
          [1.45, -1]
        ]
      }
    },
    {
      audioId: 'sine.wav',
      start: 0.5 + 3 / RATE,
      source: { start: 0.25, end: 1.75 },
      gain: 0.5,
      automation: {
        gain: [
          [0.25, -20],
          [1.75, 30]
        ],
        pan: [[0.25, 1]]
      }
    }
  ])
};
