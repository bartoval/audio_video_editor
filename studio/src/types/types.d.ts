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
