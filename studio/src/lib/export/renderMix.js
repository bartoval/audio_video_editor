// @ts-check

import Buffer from '../audio/nodes/Buffer';
import Volume from '../audio/nodes/Volume';
import Pan from '../audio/nodes/Pan';
import { fadesToVolumeData } from '../../project/fades';
import { clipDuration } from '../../project/selectors';
import { createEqChain } from '../audio/eq';

/**
 * @typedef {import('../../project/model').Project} Project
 * @typedef {import('../../project/model').Clip} Clip
 */

/** Rate of the exported mix: what AAC and Opus encoders take */
export const MIX_SAMPLE_RATE = 48000;

/**
 * Play one clip into the offline context through the nodes playback uses
 * @param {OfflineAudioContext} context
 * @param {Clip} clip
 * @param {AudioBuffer} audio - the clip's region at its stretch and pitch
 */
const playClip = (context, clip, audio) => {
  const source = context.createBufferSource();
  source.buffer = audio;

  const volume = new Volume({
    gain: clip.gain,
    volumeData: fadesToVolumeData(clip, clipDuration(clip))
  });
  volume.createNode(context);
  volume.setGain(clip.start, 0);

  const eq = createEqChain(context);
  eq.set(clip.eq ?? null);

  const pan = new Pan({ panValue: clip.pan });
  pan.createNode(context);
  pan.setNodeValue();

  source.connect(volume.getNode());
  volume.connectNode(eq.input);
  eq.output.connect(pan.getNode());
  pan.connectNode(context.destination);
  source.start(clip.start);
};

/**
 * Render the project's stereo mix from 0 to `duration`, as playback sounds: each clip's
 * region at its stretch and pitch (the same renders playback uses), its fades, gain, EQ and
 * pan.
 * @param {Project} project
 * @param {number} duration - seconds
 * @param {import('../audio/nodes/Buffer').AudioLoader} loader - where the clips' audio is read
 * @returns {Promise<AudioBuffer>}
 */
export async function renderMix(project, duration, loader) {
  const context = new OfflineAudioContext({
    numberOfChannels: 2,
    length: Math.max(1, Math.ceil(duration * MIX_SAMPLE_RATE)),
    sampleRate: MIX_SAMPLE_RATE
  });
  const clips = Object.values(project.clips).filter(clip => !clip.muted && clip.start < duration);
  const buffers = clips.map(
    clip =>
      new Buffer({
        idTrack: clip.audioId,
        sourceStart: clip.source.start,
        sourceEnd: clip.source.end,
        stretchFactor: clip.stretch,
        pitchValue: clip.pitch,
        loader
      })
  );

  try {
    const audios = await Promise.all(buffers.map(buffer => buffer.get()));
    clips.forEach((clip, index) => playClip(context, clip, audios[index]));

    return await context.startRendering();
  } finally {
    buffers.forEach(buffer => buffer.release());
  }
}
