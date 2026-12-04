// @ts-check

/**
 * The audio engine (ADR 015): outside this folder nothing creates an audio context or a node,
 * or decodes audio.
 */
import { AudioEngine } from './Engine';
import { MixerEngine } from '../mixer/MixerEngine';

/**
 * The engine: native Web Audio nodes (ADR 015), or the WASM mixer behind the same interface
 * (ADR 016: a developer switch until it becomes the default)
 * @param {{ loader: import('../nodes/Buffer').AudioLoader, mixer?: boolean,
 *   rings?: import('../mixer/MixerEngine').RingOptions }} options - rings: the mixer's ring
 *   parameters, for tests and measures
 * @returns {AudioEngine | MixerEngine}
 */
export const createEngine = ({ loader, mixer = false, rings }) =>
  mixer ? new MixerEngine({ loader, rings }) : new AudioEngine({ loader });

export { AudioEngine };
export { renderOffline } from './renderOffline';
export { decode } from './decode';
export { PROJECT_RATE } from './context';
