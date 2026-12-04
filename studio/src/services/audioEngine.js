// @ts-check

import { createEngine } from '../lib/audio/engine';
import MasterClock from '../lib/MasterClock';
import BufferLoader from './local/BufferLoader';

/**
 * Developer switch (ADR 016, stage 2a): `localStorage['studio.engine'] = 'mixer'`, then reload,
 * plays through the WASM mixer. Not project data and not in the UI.
 */
const useMixer = () => {
  try {
    return localStorage.getItem('studio.engine') === 'mixer';
  } catch {
    return false;
  }
};

/** The app's audio engine, reading clips' audio from this device */
const audioEngine = createEngine({ loader: new BufferLoader(), mixer: useMixer() });

// The clock follows what is heard (ADR 015): the picture moves with the sound
MasterClock.followHeardTime(() => audioEngine.heardTime());

export default audioEngine;
