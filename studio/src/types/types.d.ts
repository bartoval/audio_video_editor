/**
 * Consolidated type definitions
 *
 * Usage in JS files:
 * // @ts-check
 * /** @type {import('./types/types').PlaybackState} *\/
 */

// ============================================================================
// Global Declarations
// ============================================================================

declare global {
  interface Window {
    /** Shared AudioContext instance */
    audioContextInstance: AudioContext;
  }
}

// Vite environment variables
interface ImportMetaEnv {
  readonly VITE_API_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

// ============================================================================
// Store Types
// ============================================================================

export type StateUpdater<T> = Partial<T> | ((prevState: T) => Partial<T> | undefined);
export type StoreSubscriber<T> = (newState: T) => void;
export type Unsubscribe = () => boolean;

export type ActionCreator<T, Args extends unknown[] = unknown[]> = (
  state: T,
  ...args: Args
) => Partial<T> | undefined;

export interface StoreOptions<T, A extends Record<string, ActionCreator<T>>> {
  actions?: A;
}

export interface Store<
  T,
  A extends Record<string, (...args: unknown[]) => void> = Record<string, never>
> {
  getState: () => T;
  setState: (updater: StateUpdater<T>) => void;
  subscribe: (callback: StoreSubscriber<T>) => Unsubscribe;
  actions: A;
}

export interface TimeSlice {
  start: number;
  end: number;
}

export interface PlaybackState {
  duration: number;
  time: number;
  isPlaying: boolean;
  isLoopEnabled: boolean;
  timeSlice: TimeSlice;
}

export interface PlaybackActions {
  sync: (clock: { time: number; isPlaying: boolean; duration: number }) => void;
  resetLoop: () => void;
  setTimeSlice: (slice: TimeSlice) => void;
  resetTimeSlice: () => void;
  toggleLoop: () => void;
  setLoopEnabled: (enabled: boolean) => void;
}

export type PlaybackStore = Store<PlaybackState, PlaybackActions>;

// ============================================================================
// Audio Types
// ============================================================================

export interface VolumePointData {
  times: Float32Array | number[];
  /** 0-1 */
  values: Float32Array | number[];
}

export interface VolumeSample {
  startTime: number;
  durationTime: number;
  data: VolumePointData;
}

export type VolumeEnvelope = VolumeSample[];

export interface VolumeConfig {
  volumeData?: VolumeEnvelope;
  /** 0-2, default 1 */
  gain?: number;
}

export interface AudioConfig {
  id: string | number;
  /** Library audio the clip plays from */
  idTrack: string | number;
  startTime?: number;
  /** Seconds in the library audio where the clip's region starts */
  sourceStart?: number;
  /** Seconds in the library audio where it ends */
  sourceEnd?: number;
  /** Output length / region length */
  stretchFactor?: number;
  /** Semitones */
  pitch?: number;
  /** -1 to 1 */
  panValue?: number;
  volumeData?: VolumeEnvelope;
  /** Its EQ (ADR 014), null for none */
  eq?: import('../project/eq').Eq | null;
  /** Where the audio is read from and its renders stored */
  loader: import('../lib/audio/nodes/Buffer').AudioLoader;
}

/** -1 (left) to 1 (right), 0 center */
export type PanValue = number;

// ============================================================================
// Track Types
// ============================================================================

export type FadeCurve = 'linear' | 'log' | 's';

export interface FadeHandlesConfig {
  id: string;
  duration: number;
  fadeIn?: number;
  fadeOut?: number;
}

export interface FadeChangeData {
  type: 'in' | 'out';
  fadeIn: number;
  fadeOut: number;
}

export interface FadeHandlesCallbacks {
  onFadeChange?: (data: FadeChangeData) => void;
}

export type DragOperation = 'move' | 'resize-left' | 'resize-right';

export interface DragContext {
  operation: DragOperation;
  startPosX: number;
  startTime: number;
  startDuration: number;
}

// ============================================================================
// Services Types
// ============================================================================

export type TileStatus = 'pending' | 'loading' | 'ready' | 'error';

export interface TileMetadata {
  status: TileStatus;
  data: Float32Array | null;
  timestamp: number;
  promise: Promise<Float32Array> | null;
}

export interface TileResult {
  tileIdx: number;
  tileStart: number;
  tileEnd: number;
  peaks: Float32Array;
}

export interface PersistOptions {
  key: string;
  fields?: string[] | null;
  debounce?: number;
}

// ============================================================================
// Utils Types
// ============================================================================

// ============================================================================
// Internal Instances
// ============================================================================
export type AudioInstance = import('../lib/audio/Audio').default;
