/**
 * The time-stretch of a long region, in a real browser: rubberband in parallel workers, its
 * pieces joined (stretchChunks.js). A glide whose pitch rises 127 Hz a second: stretched, its
 * pitch must still only rise (0.4 s played twice at a join would drop it about 50 Hz), reach its
 * last pitch (the end kept), and last exactly the region's length times the factor.
 */
import { describe, it, expect } from 'vitest';
import AudioProcessor from '../../src/lib/audio/AudioProcessor';
import { PROJECT_RATE } from '../../src/lib/audio/engine';

const RATE = PROJECT_RATE;
const SECONDS = 30;
const LOW = 200;
const HIGH = 4000;

/** A stereo glide from LOW to HIGH Hz over SECONDS */
const glide = () => {
  const length = SECONDS * RATE;
  const buffer = new AudioBuffer({ length, numberOfChannels: 2, sampleRate: RATE });
  let phase = 0;
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) {
    phase += (2 * Math.PI * (LOW + ((HIGH - LOW) * i) / length)) / RATE;
    data[i] = 0.4 * Math.sin(phase);
  }
  buffer.copyToChannel(data, 1);
  return buffer;
};

/** Its pitch, from zero crossings, over each quarter second */
const pitches = buffer => {
  const data = buffer.getChannelData(0);
  const window = RATE / 4;
  const found = [];
  for (let from = 0; from + window <= data.length; from += window) {
    let crossings = 0;
    for (let i = from + 1; i < from + window; i++) {
      if (data[i - 1] < 0 !== data[i] < 0) crossings++;
    }
    found.push((crossings / 2) * 4);
  }
  return found;
};

describe('the time-stretch of a long region', () => {
  it.each([
    ['faster (124%)', 1 / 1.24],
    ['slower (80%)', 1.25]
  ])(
    'plays it %s once, whole, and as long as its share',
    { timeout: 120000 },
    async (_, factor) => {
      const source = glide();

      const { buffer } = await AudioProcessor.stretch(source, factor, 0);

      expect(buffer.length).toBe(Math.round(source.length * factor));
      const found = pitches(buffer);
      // Each quarter second no lower than the one before, within the count's own slack; not the
      // last, where rubberband settles its tail
      const drops = found.slice(0, -1).filter((pitch, i) => i > 0 && pitch < found[i - 1] - 25);
      expect(drops).toEqual([]);
      // The end is there: the last quarter second near the top of the glide
      expect(found.at(-1)).toBeGreaterThan(HIGH * 0.95);
    }
  );
});
