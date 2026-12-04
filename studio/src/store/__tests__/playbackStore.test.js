import { describe, it, expect, beforeEach } from 'vitest';
import playbackStore from '../playbackStore.js';
import { MasterClock } from '../../lib';

describe('playbackStore', () => {
  const state = () => playbackStore.getState();

  beforeEach(() => {
    MasterClock.init(100);
    playbackStore.actions.resetLoop();
  });

  describe('mirrors the clock', () => {
    it('follows its length, time and playing state', () => {
      MasterClock.init(60);
      MasterClock.seekTo(12);

      expect(state()).toMatchObject({ duration: 60, time: 12, isPlaying: false });

      MasterClock.play();
      expect(state().isPlaying).toBe(true);

      MasterClock.pause();
      expect(state().isPlaying).toBe(false);
    });

    it('follows every tick of a playing clock', () => {
      MasterClock.play();
      MasterClock.tick(1000);
      MasterClock.tick(1500);

      expect(state().time).toBeCloseTo(0.5);
      MasterClock.pause();
    });

    it('never drives the clock', () => {
      playbackStore.actions.sync({ time: 50, isPlaying: true, duration: 100 });

      expect(MasterClock.getTime()).toBe(0);
      expect(MasterClock.isPlaying()).toBe(false);
    });
  });

  describe('loop slice', () => {
    it('starts as the whole timeline, without loop', () => {
      expect(state()).toMatchObject({ isLoopEnabled: false, timeSlice: { start: 0, end: 100 } });
    });

    it('keeps covering the whole timeline when its length changes', () => {
      MasterClock.setDuration(140);

      expect(state().timeSlice).toEqual({ start: 0, end: 140 });
    });

    it('stays inside a shorter timeline when it covered part of it', () => {
      playbackStore.actions.setTimeSlice({ start: 20, end: 90 });

      MasterClock.setDuration(50);

      expect(state().timeSlice).toEqual({ start: 20, end: 50 });
    });

    it('refuses a slice outside the timeline', () => {
      playbackStore.actions.setTimeSlice({ start: 30, end: 150 });

      expect(state().timeSlice).toEqual({ start: 0, end: 100 });
    });

    it('toggles the loop, and a new timeline turns it off', () => {
      playbackStore.actions.toggleLoop();
      expect(state().isLoopEnabled).toBe(true);

      playbackStore.actions.setTimeSlice({ start: 10, end: 20 });
      playbackStore.actions.resetLoop();

      expect(state()).toMatchObject({ isLoopEnabled: false, timeSlice: { start: 0, end: 100 } });
    });
  });
});
