// @ts-check

import { PROJECT_RATE } from './context';
import { declickIn, eqOf, fadesOf, startClip, toFrames, wireClip } from './graph';
import { loadClipAudio } from './sources';

/**
 * @typedef {import('../../../project/mix').Mix} Mix
 * @typedef {import('../nodes/Buffer').AudioLoader} AudioLoader
 */

/**
 * Render a mix's stereo output from `start` to `end`, as playback sounds: each clip through
 * the same nodes (graph.js), its audio from the same renders.
 * @param {Mix} mix
 * @param {Object} options
 * @param {number} options.end - seconds
 * @param {number} [options.start] - seconds
 * @param {number} [options.sampleRate]
 * @param {AudioLoader} options.loader - where the clips' audio is read
 * @returns {Promise<AudioBuffer>}
 */
export async function renderOffline(mix, { start = 0, end, sampleRate = PROJECT_RATE, loader }) {
  const first = toFrames(start, sampleRate);
  const context = new OfflineAudioContext({
    numberOfChannels: 2,
    length: Math.max(1, toFrames(end, sampleRate) - first),
    sampleRate
  });
  const clips = Object.values(mix.clips).filter(
    clip => !clip.muted && clip.start < end && clip.start + clip.duration > start
  );
  const buffers = clips.map(clip => loadClipAudio(mix.sources[clip.source], clip, loader));

  try {
    const audios = await Promise.all(buffers.map(buffer => buffer.get()));
    // The master and transport buses, as playback has them: a start inside the timeline fades in
    const master = context.createGain();
    master.connect(context.destination);
    const transport = context.createGain();
    transport.connect(master);
    if (first > 0) declickIn(transport.gain, 0);
    clips.forEach((clip, index) => {
      const nodes = wireClip(context, transport, {
        buffer: audios[index],
        gain: clip.gain,
        pan: clip.pan,
        eq: eqOf(clip),
        fades: fadesOf(clip, mix.edgeFade ?? 0)
      });
      startClip(nodes, { originFrame: -first, from: start, start: clip.start, sampleRate });
    });

    return await context.startRendering();
  } finally {
    buffers.forEach(buffer => buffer.release());
  }
}
