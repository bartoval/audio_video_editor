// @ts-check

import Volume from '../nodes/Volume';
import Pan from '../nodes/Pan';
import { createEqChain } from '../eq';
import { fadesToVolumeData, withEdgeFades } from '../../../project/fades';

/**
 * @typedef {import('../../../project/mix').ClipMix} ClipMix
 * @typedef {import('../../../project/eq').Eq} Eq
 * @typedef {import('../../../project/eq').EqBand} EqBand
 * @typedef {import('@/types').VolumeEnvelope} VolumeEnvelope
 */

/**
 * A clip's nodes: source → fades → gain → inserts → pan → destination. Playback, the export
 * and the audition all wire a clip here, so they sound the same.
 * @typedef {Object} ClipNodes
 * @property {AudioBufferSourceNode} source
 * @property {Volume} volume
 * @property {import('../eq').EqChain} eq
 * @property {Pan} pan
 * @property {(when: number, offset?: number, duration?: number) => void} start
 * @property {(when: number) => void} stopAt - stop the source at a context time
 * @property {() => void} release - stop and disconnect
 */

/**
 * The clip's EQ, from its inserts
 * @param {ClipMix} clip
 * @returns {Eq | null}
 */
export const eqOf = clip => clip.inserts.find(insert => insert.type === 'eq')?.params ?? null;

/**
 * The gain envelope of the clip's fades, in seconds from its start, with the mix's edge fades
 * @param {ClipMix} clip
 * @param {number} edgeFade - seconds; 0: none
 * @returns {VolumeEnvelope}
 */
export const fadesOf = (clip, edgeFade) =>
  /** @type {VolumeEnvelope} */ (
    /** @type {unknown} */ (
      fadesToVolumeData(
        withEdgeFades(
          {
            fadeIn: clip.fades.in,
            fadeOut: clip.fades.out,
            fadeInCurve: clip.fades.inCurve,
            fadeOutCurve: clip.fades.outCurve
          },
          clip.duration,
          edgeFade
        ),
        clip.duration
      )
    )
  );

/**
 * Wire a clip's audio to a destination
 * @param {BaseAudioContext} context
 * @param {AudioNode} destination
 * @param {Object} options
 * @param {AudioBuffer} options.buffer - the clip's audio
 * @param {number} options.gain
 * @param {number} options.pan
 * @param {Eq | null} options.eq
 * @param {EqBand | null} [options.solo] - a band heard alone
 * @param {VolumeEnvelope} options.fades - none for the audition
 * @returns {ClipNodes}
 */
export function wireClip(context, destination, { buffer, gain, pan, eq, solo = null, fades }) {
  const source = context.createBufferSource();
  source.buffer = buffer;

  const volume = new Volume({ gain, volumeData: fades });
  volume.createNode(context);

  const panner = new Pan({ panValue: pan });
  panner.createNode(context);
  panner.setNodeValue();

  // The EQ goes from the clip's gain to the pan: nothing in between when it shapes nothing
  const eqChain = createEqChain(
    context,
    /** @type {GainNode} */ (volume.master),
    /** @type {StereoPannerNode} */ (panner.getNode())
  );
  eqChain.set(eq);
  if (solo) eqChain.listen(solo);

  source.connect(volume.getNode());
  panner.connectNode(destination);

  let started = false;

  return {
    source,
    volume,
    eq: eqChain,
    pan: panner,
    start(when, offset, duration) {
      started = true;
      source.start(when, offset, duration);
    },
    stopAt(when) {
      if (started) source.stop(when);
    },
    release() {
      source.onended = null;
      if (started) source.stop();
      source.disconnect();
      eqChain.disconnect();
      volume.removeNode();
      panner.disconnectNode();
      panner.removeNode();
    }
  };
}

/** How long the transport fades a start inside the timeline in, and a stop out, s */
export const DECLICK = 0.004;

/**
 * Fade the transport in from silence at a context time: playback starting inside the timeline
 * does not jump from silence to a full sample
 * @param {AudioParam} gain - the transport's
 * @param {number} at - context seconds
 */
export function declickIn(gain, at) {
  gain.setValueAtTime(0, at);
  gain.linearRampToValueAtTime(1, at + DECLICK);
}

/**
 * A time in frames of a rate: the engine turns seconds into frames here, once, and counts in
 * whole frames from there
 * @param {number} seconds
 * @param {number} sampleRate
 */
export const toFrames = (seconds, sampleRate) => Math.round(seconds * sampleRate);

/**
 * Start a clip's nodes on the timeline, on whole frames. `originFrame` is the context frame at
 * which timeline time 0 would play; playback starts at timeline time `from`. A clip already
 * under `from` starts at once, inside its audio; a later one waits for its start. It plays its
 * whole audio; the fades are scheduled with it. Each time is one division of whole frames, so
 * the same frame is always the same time.
 * @param {ClipNodes} nodes
 * @param {Object} timing
 * @param {number} timing.originFrame
 * @param {number} timing.from
 * @param {number} timing.start - the clip's timeline start
 * @param {number} timing.sampleRate
 */
export function startClip(nodes, { originFrame, from, start, sampleRate }) {
  const startFrame = toFrames(start, sampleRate);
  const fromFrame = toFrames(from, sampleRate);

  nodes.volume.setGain(
    (originFrame + startFrame) / sampleRate,
    (fromFrame - startFrame) / sampleRate
  );
  nodes.start(
    (originFrame + Math.max(fromFrame, startFrame)) / sampleRate,
    Math.max(0, fromFrame - startFrame) / sampleRate
  );
}
