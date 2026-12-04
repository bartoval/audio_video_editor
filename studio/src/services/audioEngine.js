// @ts-check

import { createEngine } from '../lib/audio/engine';

export { outputInfo } from '../lib/audio/engine';
import MasterClock from '../lib/MasterClock';
import BufferLoader from './local/BufferLoader';

/**
 * The WASM mixer plays (ADR 016). Developer switch until stage 4b removes the native graph:
 * `localStorage['studio.engine'] = 'native'`, then reload. Not project data and not in the UI.
 */
const useNative = () => {
  try {
    return localStorage.getItem('studio.engine') === 'native';
  } catch {
    return false;
  }
};

/** Whether the native engine plays, by the developer switch */
export const isNative = useNative();

/** The app's audio engine, reading clips' audio from this device */
const audioEngine = createEngine({ loader: new BufferLoader(), native: isNative });

// The clock follows what is heard (ADR 015): the picture moves with the sound
MasterClock.followHeardTime(() => audioEngine.heardTime());

export default audioEngine;
