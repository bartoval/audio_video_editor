// @ts-check

/**
 * @typedef {import('@types').PlaybackState} PlaybackState
 */

/**
 * Playback Store - what the UI reads about playback.
 *
 * Time, playing state and length belong to MasterClock (ADR 008): the store mirrors
 * them and never drives the clock. It owns only the loop (on/off and its time slice).
 * To play, pause or seek, use PlaybackCommands (or MasterClock).
 */
import { MasterClock } from '../lib';

import { createStore } from './createStore';

/** @type {PlaybackState} */
const initialState = {
  duration: 0,
  time: 0,
  isPlaying: false,
  isLoopEnabled: false,
  timeSlice: { start: 0, end: 0 }
};

const playbackStore = createStore(initialState, {
  actions: {
    /**
     * The clock moved, played, paused or got a new length
     * @param {PlaybackState} state
     * @param {{ time: number, isPlaying: boolean, duration: number }} clock
     */
    sync(state, { time, isPlaying, duration }) {
      if (time === state.time && isPlaying === state.isPlaying && duration === state.duration) {
        return undefined;
      }

      if (duration === state.duration) {
        return { time, isPlaying };
      }

      // A slice over the whole timeline follows its new length; any other stays inside it
      const { start, end } = state.timeSlice;
      const wasWhole = start === 0 && end === state.duration;
      const timeSlice = wasWhole
        ? { start: 0, end: duration }
        : { start: Math.min(start, duration), end: Math.min(end, duration) };

      return { time, isPlaying, duration, timeSlice };
    },

    /** A new timeline: no loop, the slice is all of it */
    resetLoop(state) {
      return { isLoopEnabled: false, timeSlice: { start: 0, end: state.duration } };
    },

    setTimeSlice(state, slice) {
      const { start, end } = slice;

      if (isNaN(start) || isNaN(end) || start < 0 || end > state.duration || start >= end) {
        console.warn('[PlaybackStore] Invalid time slice:', slice);

        return undefined;
      }

      return { timeSlice: { start, end } };
    },

    resetTimeSlice(state) {
      return { timeSlice: { start: 0, end: state.duration } };
    },

    toggleLoop(state) {
      return { isLoopEnabled: !state.isLoopEnabled };
    },

    setLoopEnabled(state, enabled) {
      return { isLoopEnabled: enabled };
    }
  }
});

MasterClock.subscribe((time, isPlaying, duration) =>
  playbackStore.actions.sync({ time, isPlaying, duration })
);

export default playbackStore;
