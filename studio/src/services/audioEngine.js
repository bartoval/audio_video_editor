// @ts-check

import { createEngine } from '../lib/audio/engine';

export { outputInfo } from '../lib/audio/engine';
import MasterClock from '../lib/MasterClock';
import BufferLoader from './local/BufferLoader';

/** The app's audio engine, the WASM mixer (ADR 016), reading clips' audio from this device */
const audioEngine = createEngine({ loader: new BufferLoader() });

// The clock follows what is heard (ADR 015): the picture moves with the sound
MasterClock.followHeardTime(() => audioEngine.heardTime());

export default audioEngine;
