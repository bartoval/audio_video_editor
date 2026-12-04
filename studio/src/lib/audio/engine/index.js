// @ts-check

/**
 * The audio engine (ADR 015): outside this folder nothing creates an audio context or a node,
 * or decodes audio.
 */
import { AudioEngine } from './Engine';
import { MixerEngine } from '../mixer/MixerEngine';

/**
 * The engine: native Web Audio nodes (ADR 015), or the WASM mixer behind the same interface
 * (ADR 016, stage 2a: a developer switch until it becomes the default)
 * @param {{ loader: import('../nodes/Buffer').AudioLoader, mixer?: boolean }} options
 * @returns {AudioEngine | MixerEngine}
 */
export const createEngine = ({ loader, mixer = false }) =>
  mixer ? new MixerEngine({ loader }) : new AudioEngine({ loader });

export { AudioEngine };
export { renderOffline } from './renderOffline';
export { decode } from './decode';
export { PROJECT_RATE } from './context';
