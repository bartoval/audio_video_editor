import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import MasterClock from '../MasterClock.js';

// Helper to flush RAF
const flushRAF = () => new Promise(resolve => requestAnimationFrame(resolve));

describe('MasterClock', () => {
  let mockVideoElement;
  let consoleWarnSpy;
  let consoleErrorSpy;

  beforeEach(() => {
    // Reset MasterClock state before each test
    MasterClock.dispose();

    // Mock video element
    mockVideoElement = {
      currentTime: 0,
      paused: false,
      readyState: 4, // HAVE_ENOUGH_DATA
      currentSrc: 'blob:video',
      play: vi.fn(async () => {}),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    };

    // Spy on console methods
    consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    vi.clearAllMocks();
  });

  afterEach(() => {
    MasterClock.dispose();
    consoleWarnSpy.mockRestore();
    consoleErrorSpy.mockRestore();
  });

  describe('initialization', () => {
    it('initializes with valid duration', () => {
      MasterClock.init(120);

      expect(MasterClock.getDuration()).toBe(120);
      expect(MasterClock.getTime()).toBe(0);
      expect(MasterClock.isPlaying()).toBe(false);
    });

    it('throws error for invalid duration', () => {
      expect(() => MasterClock.init(NaN)).toThrow('[MasterClock] Invalid duration');
      expect(() => MasterClock.init(-1)).toThrow('[MasterClock] Invalid duration');
    });

    it('resets state on re-initialization', () => {
      MasterClock.init(100);
      MasterClock.seekTo(50);
      MasterClock.play();

      MasterClock.init(200);

      expect(MasterClock.getDuration()).toBe(200);
      expect(MasterClock.getTime()).toBe(0);
      expect(MasterClock.isPlaying()).toBe(false);
    });
  });

  describe('registration', () => {
    beforeEach(() => {
      MasterClock.init(100);
    });

    it('registers video element', () => {
      MasterClock.registerVideo(mockVideoElement);

      // Should sync on seekTo
      MasterClock.seekTo(10);
      expect(mockVideoElement.currentTime).toBe(10);
    });
  });

  describe('following the time heard', () => {
    let heard;

    beforeEach(() => {
      MasterClock.init(100);
      MasterClock.registerVideo({ ...mockVideoElement, paused: true });
      heard = null;
      MasterClock.followHeardTime(() => heard);
      MasterClock.seekTo(10);
      MasterClock.play();
      MasterClock.tick(1000);
    });

    it('holds still until the first sound is heard', () => {
      MasterClock.tick(1500);

      expect(MasterClock.getTime()).toBe(10);
    });

    it('is the time heard once there is one, not the frames counted', () => {
      heard = 10.25;
      MasterClock.tick(1100);

      expect(MasterClock.getTime()).toBe(10.25);
    });

    it('starts the video with the first sound heard', () => {
      const video = { ...mockVideoElement, paused: true };
      MasterClock.registerVideo(video);
      MasterClock.tick(1050);
      expect(video.play).not.toHaveBeenCalled();

      heard = 10;
      MasterClock.tick(1100);
      expect(video.play).toHaveBeenCalled();
    });

    it('takes the picture back with the sound when the engine loops', () => {
      const video = { ...mockVideoElement, paused: false, currentTime: 0 };
      MasterClock.registerVideo(video);
      heard = 19.99;
      MasterClock.tick(1100);
      video.currentTime = 19.99;

      // The loop's wrap, heard: back at its start
      heard = 12.004;
      MasterClock.tick(1116);
      expect(MasterClock.getTime()).toBe(12.004);
      expect(video.currentTime).toBe(12.004);

      // The clock's own jitter moves nothing
      video.currentTime = 12.02;
      heard = 12.015;
      MasterClock.tick(1132);
      expect(video.currentTime).toBe(12.02);
    });
  });

  describe('time queries', () => {
    beforeEach(() => {
      MasterClock.init(100);
    });

    it('getTime returns current time in seconds', () => {
      expect(MasterClock.getTime()).toBe(0);

      MasterClock.seekTo(25.5);
      expect(MasterClock.getTime()).toBe(25.5);
    });

    it('getDuration returns total duration', () => {
      expect(MasterClock.getDuration()).toBe(100);
    });

    it('isPlaying returns playback state', () => {
      expect(MasterClock.isPlaying()).toBe(false);

      MasterClock.play();
      expect(MasterClock.isPlaying()).toBe(true);

      MasterClock.pause();
      expect(MasterClock.isPlaying()).toBe(false);
    });
  });

  describe('seekTo', () => {
    beforeEach(() => {
      MasterClock.init(100);
    });

    it('seeks to valid time', () => {
      MasterClock.seekTo(50);
      expect(MasterClock.getTime()).toBe(50);
    });

    it('clamps to duration', () => {
      MasterClock.seekTo(150);
      expect(MasterClock.getTime()).toBe(100);
    });

    it('throws error for invalid time', () => {
      expect(() => MasterClock.seekTo(NaN)).toThrow('[MasterClock] Invalid seek time');
      expect(() => MasterClock.seekTo(-5)).toThrow('[MasterClock] Invalid seek time');
    });

    it('syncs video element on seek', () => {
      MasterClock.registerVideo(mockVideoElement);

      MasterClock.seekTo(30);
      expect(mockVideoElement.currentTime).toBe(30);
    });

    it('notifies subscribers on seek', () => {
      const subscriber = vi.fn();
      MasterClock.subscribe(subscriber);

      MasterClock.seekTo(25);

      expect(subscriber).toHaveBeenCalledWith(25, false, 100);
    });
  });

  describe('playback control', () => {
    beforeEach(() => {
      MasterClock.init(100);
    });

    it('play starts playback', () => {
      MasterClock.play();

      expect(MasterClock.isPlaying()).toBe(true);
    });

    it('play does nothing if already playing', () => {
      const subscriber = vi.fn();
      MasterClock.subscribe(subscriber);

      MasterClock.play();
      subscriber.mockClear();

      MasterClock.play();

      expect(subscriber).not.toHaveBeenCalled();
    });

    it('pause stops playback', () => {
      MasterClock.play();
      MasterClock.pause();

      expect(MasterClock.isPlaying()).toBe(false);
    });

    it('stop resets to zero', () => {
      MasterClock.seekTo(50);
      MasterClock.play();

      MasterClock.stop();

      expect(MasterClock.getTime()).toBe(0);
      expect(MasterClock.isPlaying()).toBe(false);
    });

    it('play notifies subscribers', () => {
      const subscriber = vi.fn();
      MasterClock.subscribe(subscriber);

      MasterClock.play();

      expect(subscriber).toHaveBeenCalledWith(0, true, 100);
    });

    it('pause notifies subscribers', () => {
      const subscriber = vi.fn();
      MasterClock.subscribe(subscriber);

      MasterClock.play();
      subscriber.mockClear();

      MasterClock.pause();

      expect(subscriber).toHaveBeenCalledWith(0, false, 100);
    });

    it('stop notifies subscribers', () => {
      const subscriber = vi.fn();
      MasterClock.subscribe(subscriber);

      MasterClock.seekTo(50);
      MasterClock.play();
      subscriber.mockClear();

      MasterClock.stop();

      expect(subscriber).toHaveBeenCalledWith(0, false, 100);
    });
  });

  describe('tick (RAF updates)', () => {
    beforeEach(() => {
      MasterClock.init(100);
    });

    it('returns 0 when not playing', () => {
      const dt = MasterClock.tick(1000);
      expect(dt).toBe(0);
      expect(MasterClock.getTime()).toBe(0);
    });

    it('returns 0 on first tick', () => {
      MasterClock.play();

      const dt = MasterClock.tick(1000);

      expect(dt).toBe(0);
      expect(MasterClock.getTime()).toBe(0);
    });

    it('advances time on subsequent ticks', () => {
      MasterClock.play();

      MasterClock.tick(1000); // First tick (baseline)
      const dt = MasterClock.tick(1016.67); // ~1 frame at 60fps

      expect(dt).toBeCloseTo(0.01667, 4); // ~16.67ms in seconds
      expect(MasterClock.getTime()).toBeCloseTo(0.01667, 4);
    });

    it('uses performance.now() if no timestamp provided', () => {
      const performanceSpy = vi.spyOn(performance, 'now').mockReturnValue(2000);

      MasterClock.play();
      MasterClock.tick(); // First tick

      performanceSpy.mockReturnValue(2016.67);
      const dt = MasterClock.tick(); // Second tick

      expect(dt).toBeCloseTo(0.01667, 4);

      performanceSpy.mockRestore();
    });

    it('pauses at duration end', () => {
      MasterClock.init(0.05); // 50ms duration
      MasterClock.play();

      MasterClock.tick(1000);
      MasterClock.tick(1100); // Advance beyond duration

      expect(MasterClock.getTime()).toBe(0.05);
      expect(MasterClock.isPlaying()).toBe(false);
    });

    it('does not pause at duration if duration is 0', () => {
      MasterClock.init(0);
      MasterClock.play();

      MasterClock.tick(1000);
      MasterClock.tick(1016.67);

      expect(MasterClock.isPlaying()).toBe(true);
    });
  });

  describe('subscriptions', () => {
    beforeEach(() => {
      MasterClock.init(100);
    });

    it('subscribe returns unsubscribe function', () => {
      const subscriber = vi.fn();
      const unsubscribe = MasterClock.subscribe(subscriber);

      expect(typeof unsubscribe).toBe('function');
    });

    it('notifies subscriber on state changes', () => {
      const subscriber = vi.fn();
      MasterClock.subscribe(subscriber);

      MasterClock.play();
      expect(subscriber).toHaveBeenCalledWith(0, true, 100);

      MasterClock.pause();
      expect(subscriber).toHaveBeenCalledWith(0, false, 100);

      MasterClock.seekTo(50);
      expect(subscriber).toHaveBeenCalledWith(50, false, 100);
    });

    it('unsubscribe stops notifications', () => {
      const subscriber = vi.fn();
      const unsubscribe = MasterClock.subscribe(subscriber);

      unsubscribe();
      subscriber.mockClear();

      MasterClock.play();

      expect(subscriber).not.toHaveBeenCalled();
    });

    it('handles multiple subscribers', () => {
      const subscriber1 = vi.fn();
      const subscriber2 = vi.fn();

      MasterClock.subscribe(subscriber1);
      MasterClock.subscribe(subscriber2);

      MasterClock.play();

      expect(subscriber1).toHaveBeenCalledWith(0, true, 100);
      expect(subscriber2).toHaveBeenCalledWith(0, true, 100);
    });

    it('catches subscriber errors without throwing', () => {
      const errorSubscriber = vi.fn(() => {
        throw new Error('Subscriber error');
      });
      const normalSubscriber = vi.fn();

      MasterClock.subscribe(errorSubscriber);
      MasterClock.subscribe(normalSubscriber);

      expect(() => MasterClock.play()).not.toThrow();

      expect(errorSubscriber).toHaveBeenCalled();
      expect(normalSubscriber).toHaveBeenCalled();
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        '[MasterClock] Subscriber error:',
        expect.any(Error)
      );
    });
  });

  describe('getSyncStatus', () => {
    beforeEach(() => {
      MasterClock.init(100);
      MasterClock.seekTo(25);
    });

    it('returns basic status', () => {
      const status = MasterClock.getSyncStatus();

      expect(status.masterTime).toBe(25);
      expect(status.isPlaying).toBe(false);
      expect(status.subscriberCount).toBeGreaterThanOrEqual(0);
    });

    it('includes video status when registered', () => {
      mockVideoElement.currentTime = 25.1;
      MasterClock.registerVideo(mockVideoElement);

      const status = MasterClock.getSyncStatus();

      expect(status.videoTime).toBe(25.1);
      expect(status.videoDrift).toBeCloseTo(100, 0); // 0.1s * 1000ms
    });

    it('tracks subscriber count', () => {
      const status1 = MasterClock.getSyncStatus();
      const initialCount = status1.subscriberCount;

      const unsubscribe = MasterClock.subscribe(() => {});

      const status2 = MasterClock.getSyncStatus();
      expect(status2.subscriberCount).toBe(initialCount + 1);

      unsubscribe();

      const status3 = MasterClock.getSyncStatus();
      expect(status3.subscriberCount).toBe(initialCount);
    });
  });

  describe('dispose', () => {
    beforeEach(() => {
      MasterClock.init(100);
      MasterClock.registerVideo(mockVideoElement);
      MasterClock.seekTo(50);
      MasterClock.play();
    });

    it('resets all state', () => {
      MasterClock.dispose();

      expect(MasterClock.getTime()).toBe(0);
      expect(MasterClock.getDuration()).toBe(0);
      expect(MasterClock.isPlaying()).toBe(false);
    });

    it('clears subscribers', () => {
      const subscriber = vi.fn();
      MasterClock.subscribe(subscriber);

      MasterClock.dispose();

      const status = MasterClock.getSyncStatus();
      expect(status.subscriberCount).toBe(0);
    });

    it('stops sync monitoring', async () => {
      MasterClock.dispose();

      // Wait for any pending sync checks
      await new Promise(resolve => setTimeout(resolve, 200));

      // Should not crash or warn after dispose
      expect(consoleWarnSpy).not.toHaveBeenCalled();
    });

    it('clears registered elements', () => {
      MasterClock.dispose();

      const status = MasterClock.getSyncStatus();
      expect(status.videoTime).toBeUndefined();
    });
  });

  describe('edge cases', () => {
    it('handles seek during playback', () => {
      MasterClock.init(100);
      MasterClock.play();

      MasterClock.tick(1000);
      MasterClock.tick(1050);

      MasterClock.seekTo(75);

      expect(MasterClock.getTime()).toBe(75);
      expect(MasterClock.isPlaying()).toBe(true);
    });

    it('handles rapid play/pause cycles', () => {
      MasterClock.init(100);

      MasterClock.play();
      MasterClock.pause();
      MasterClock.play();
      MasterClock.pause();

      expect(MasterClock.isPlaying()).toBe(false);
    });

    it('handles zero duration', () => {
      MasterClock.init(0);

      MasterClock.play();
      MasterClock.tick(1000);
      MasterClock.tick(1100);

      expect(MasterClock.isPlaying()).toBe(true);
    });

    it('handles video element with low readyState', () => {
      MasterClock.init(100);

      mockVideoElement.readyState = 1; // HAVE_METADATA
      mockVideoElement.currentTime = 50;
      MasterClock.registerVideo(mockVideoElement);

      MasterClock.seekTo(25);
      MasterClock.play();

      // Should not crash or throw
      expect(MasterClock.isPlaying()).toBe(true);
    });

    it('handles paused video element', () => {
      MasterClock.init(100);

      mockVideoElement.paused = true;
      mockVideoElement.currentTime = 50;
      MasterClock.registerVideo(mockVideoElement);

      MasterClock.play();

      // Should not crash or throw
      expect(MasterClock.isPlaying()).toBe(true);
    });

    it('handles multiple dispose calls', () => {
      MasterClock.init(100);

      MasterClock.dispose();

      expect(() => MasterClock.dispose()).not.toThrow();
    });

    it('handles operations after dispose', () => {
      MasterClock.init(100);
      MasterClock.dispose();

      // Should not crash
      expect(MasterClock.getTime()).toBe(0);
      expect(MasterClock.isPlaying()).toBe(false);

      const status = MasterClock.getSyncStatus();
      expect(status.masterTime).toBe(0);
    });
  });
});
