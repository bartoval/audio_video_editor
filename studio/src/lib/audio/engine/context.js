// @ts-check

/** The project's sample rate: playback, decoding and the export all run at it (ADR 015) */
export const PROJECT_RATE = 48000;

/**
 * Seconds as whole frames
 * @param {number} seconds
 * @param {number} sampleRate
 */
export const toFrames = (seconds, sampleRate) => Math.round(seconds * sampleRate);

/** @type {AudioContext | null} */
let context = null;

/**
 * The app's one AudioContext, made when first needed: the timeline, the Inspector's
 * audition and anything else that plays sound share it
 * @returns {AudioContext}
 */
export function audioContext() {
  if (!context || context.state === 'closed') {
    context = new AudioContext({ sampleRate: PROJECT_RATE });
  }

  return context;
}

/**
 * The output's sample rate and latency (seconds), as the browser reports them
 * @returns {{ sampleRate: number, latency: number }}
 */
export function outputInfo() {
  const { sampleRate, outputLatency, baseLatency } = audioContext();

  return { sampleRate, latency: outputLatency || baseLatency };
}

/** Start the context if the browser holds it (it waits for a user gesture) */
export async function resume() {
  const current = audioContext();

  if (current.state === 'suspended') {
    await current.resume().catch(error => console.warn('[audio] Resume failed:', error));
  }
}
