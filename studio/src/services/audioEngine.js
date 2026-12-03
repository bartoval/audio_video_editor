// @ts-check

import { createEngine } from '../lib/audio/engine';
import BufferLoader from './local/BufferLoader';

/** The app's audio engine, reading clips' audio from this device */
export default createEngine({ loader: new BufferLoader() });
