// @ts-check

/**
 * The audio engine (ADR 015): outside this folder nothing creates an audio context or a node,
 * or decodes audio.
 */
import { AudioEngine } from './Engine';
import { MixerEngine } from '../mixer/MixerEngine';

/**
 * The engine: the WASM mixer (ADR 016), or the native Web Audio nodes of ADR 015 behind the same
 * interface, until they are removed (stage 4b)
 * @param {{ loader: import('../nodes/Buffer').AudioLoader, native?: boolean,
 *   rings?: import('../mixer/MixerEngine').RingOptions }} options - rings: the mixer's ring
 *   parameters, for tests and measures
 * @returns {AudioEngine | MixerEngine}
 */
export const createEngine = ({ loader, native = false, rings }) =>
  native ? new AudioEngine({ loader }) : new MixerEngine({ loader, rings });

export { AudioEngine };
export { renderOffline } from './renderOffline';
export { decode } from './decode';
export { PROJECT_RATE, outputInfo } from './context';
