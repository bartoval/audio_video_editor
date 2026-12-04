/**
 * Part B.1: the WASM mixer offline, in a Worker without an AudioContext: the whole project, block
 * after block, as fast as one thread goes. Every clip reads its own ring of audio in memory.
 */
import { createMixer } from '../../../src/lib/audio/mixer/module.js';
import { RATE, fillRings, planRings, profileClips, projectLength, stemTable } from './plan.js';

const RING_FRAMES = 1 << 18;

self.onmessage = ({ data: { bytes, options } }) => {
  const mixer = createMixer(bytes);
  const clips = profileClips(options);
  const rings = planRings(mixer, clips, { eq: options.eq, ringFrames: RING_FRAMES });
  const tables = [0, 1, 2, 3].map(stem => stemTable(stem, RING_FRAMES));
  fillRings(mixer.memory, rings, RING_FRAMES, tables);

  const length = projectLength(clips);
  const blocks = Math.ceil((length * RATE) / 128);
  mixer.seek(0);
  let voiceBlocks = 0;
  let peak = 0;
  const start = performance.now();
  for (let block = 0; block < blocks; block++) {
    const [left] = mixer.process();
    voiceBlocks += mixer.playingVoices();
    if (block % 1000 === 0) peak = Math.max(peak, Math.abs(left[0]));
  }
  const ms = performance.now() - start;

  self.postMessage({
    clips: clips.length,
    length,
    blocks,
    voiceBlocks,
    ms,
    underruns: mixer.underruns(),
    heard: peak > 0,
    memoryBytes: mixer.memory.buffer.byteLength
  });
};
