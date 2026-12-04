// @ts-check

/**
 * The audio engine (ADR 015's interface): outside this folder and the mixer's, nothing creates
 * an audio context or a node, or decodes audio.
 */
import { MixerEngine } from '../mixer/MixerEngine';

/**
 * The engine: the WASM mixer (ADR 016)
 * @param {{ loader: import('./types').AudioLoader,
 *   rings?: import('../mixer/MixerEngine').RingOptions }} options - rings: the mixer's ring
 *   parameters, for tests and measures
 * @returns {MixerEngine}
 */
export const createEngine = ({ loader, rings }) => new MixerEngine({ loader, rings });

export { decode } from './decode';
export { PROJECT_RATE, outputInfo } from './context';
