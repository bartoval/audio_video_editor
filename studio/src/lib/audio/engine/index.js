// @ts-check

/**
 * The audio engine (ADR 015): outside this folder nothing creates an audio context or a node,
 * or decodes audio.
 */
export { AudioEngine, createEngine } from './Engine';
export { renderOffline } from './renderOffline';
export { decode } from './decode';
export { PROJECT_RATE } from './context';
export { tapMedia } from './media';
