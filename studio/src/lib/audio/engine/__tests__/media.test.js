import { describe, it, expect, vi, beforeEach } from 'vitest';

const fake = vi.hoisted(() => {
  const connections = [];
  const node = name => ({ name, connect: target => connections.push([name, target.name]) });
  const analyser = {
    ...node('analyser'),
    fftSize: 0,
    frequencyBinCount: 128,
    getByteFrequencyData: vi.fn(levels => levels.fill(200))
  };

  return {
    connections,
    analyser,
    context: {
      destination: { name: 'speakers' },
      createAnalyser: vi.fn(() => analyser),
      createMediaElementSource: vi.fn(() => node('media'))
    },
    resume: vi.fn(async () => {})
  };
});

vi.mock('../context', () => ({ audioContext: () => fake.context, resume: fake.resume }));

import { mediaBands } from '../media';

describe('mediaBands', () => {
  beforeEach(() => {
    fake.connections.length = 0;
    vi.clearAllMocks();
  });

  it('hears the element through the app context, and reads its spectrum', () => {
    const media = {};
    const tap = mediaBands(media);

    expect(fake.connections).toEqual([
      ['media', 'analyser'],
      ['analyser', 'speakers']
    ]);
    expect(fake.resume).toHaveBeenCalled();

    const levels = new Uint8Array(tap.bins);
    tap.read(levels);
    expect([levels.length, levels[0]]).toEqual([128, 200]);
  });

  it('routes an element only once: a second tap is the same', () => {
    const media = {};
    const first = mediaBands(media);

    expect(mediaBands(media)).toBe(first);
    expect(fake.context.createMediaElementSource).toHaveBeenCalledTimes(1);
    // Each play may follow a pause of the context: it is asked to run again
    expect(fake.resume).toHaveBeenCalledTimes(2);
  });
});
