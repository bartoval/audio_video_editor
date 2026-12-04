import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';

// Mock dependencies before import
const { mockScaleListeners } = vi.hoisted(() => ({
  mockScaleListeners: new Set()
}));

vi.mock('../ScaleManager.js', () => ({
  default: {
    getScale: vi.fn(() => 0.1),
    onChange: vi.fn(callback => {
      mockScaleListeners.add(callback);

      return () => mockScaleListeners.delete(callback);
    })
  }
}));

vi.mock('../../store/playbackStore.js', () => ({
  default: {
    getState: vi.fn(() => ({ time: 5.0 }))
  }
}));

// What the project holds: the clips and markers snapping reads
const fake = vi.hoisted(() => ({ project: { clips: {}, markers: [] } }));

vi.mock('../../project/index.js', () => ({
  project: { getProject: vi.fn(() => fake.project) },
  selectors: { clipEnd: clip => clip.start + clip.length }
}));

/** Clips in the project: { id, start, length } */
const setClips = (...clips) => {
  fake.project = {
    ...fake.project,
    clips: Object.fromEntries(clips.map(clip => [clip.id, { label: '', ...clip }]))
  };
};

/** Markers in the project: { id, time, label } */
const setMarkers = (...markers) => {
  fake.project = { ...fake.project, markers };
};

vi.mock('../../lib/utils/scale.js', () => ({
  getPosXFromTime: vi.fn(time => time * 100) // 100px per second
}));

// Import after mocks
import snappingService from '../SnappingService.js';
import scaleManager from '../ScaleManager.js';
import playbackStore from '../../store/playbackStore.js';
import { project } from '../../project/index.js';
import { getPosXFromTime } from '../../lib/utils/scale.js';

describe('SnappingService', () => {
  beforeEach(() => {
    // Reset service state
    snappingService.endDrag();
    fake.project = { clips: {}, markers: [] };

    // Reset mocks
    vi.clearAllMocks();
    getPosXFromTime.mockImplementation(time => time * 100);
    scaleManager.getScale.mockReturnValue(0.1);
    playbackStore.getState.mockReturnValue({ time: 5.0 });
  });

  afterEach(() => {
    snappingService.endDrag();
  });

  // ============================================================================
  // Basic Snap
  // ============================================================================

  describe('snap', () => {
    it('returns original position when no snap target is close', () => {
      const result = snappingService.snap(155, { visibleRange: { start: 0, end: 10 } });

      // 155 is not close to any grid point (0, 100, 200, ...)
      expect(result).toBe(155);
    });

    it('snaps to grid when close to grid point', () => {
      // Grid at 100px intervals (1s * 100px/s)
      const result = snappingService.snap(102, { visibleRange: { start: 0, end: 10 } });

      // Should snap to 100 (1 second mark)
      expect(result).toBe(100);
    });

    it('snaps to playhead when close', () => {
      playbackStore.getState.mockReturnValue({ time: 3.0 });

      // Playhead at 300px (3s * 100px/s)
      const result = snappingService.snap(305, { visibleRange: { start: 0, end: 10 } });

      expect(result).toBe(300);
    });

    it('snaps to track boundaries when registered', () => {
      setClips({ id: 'track1', start: 2.5, length: 1000 });

      const result = snappingService.snap(255, { visibleRange: { start: 0, end: 10 } });

      expect(result).toBe(250);
    });

    it('excludes specified track from snap', () => {
      setClips({ id: 'track1', start: 2.5, length: 1000 });

      const result = snappingService.snap(255, {
        visibleRange: { start: 0, end: 10 },
        excludeTrackId: 'track1'
      });

      // Should not snap to excluded track, but might snap to grid at 300
      expect(result).not.toBe(250);
    });

    it('snaps to markers when registered', () => {
      setMarkers({ id: 'm1', time: 4.5, label: 'Test Marker' });

      const result = snappingService.snap(455, { visibleRange: { start: 0, end: 10 } });

      expect(result).toBe(450);
    });
  });

  // ============================================================================
  // Hysteresis
  // ============================================================================

  describe('hysteresis', () => {
    it('maintains snap when moving slightly away within exit tolerance', () => {
      // First snap to grid point
      snappingService.beginDrag({ visibleRange: { start: 0, end: 10 } });
      const firstSnap = snappingService.snap(102, { visibleRange: { start: 0, end: 10 } });

      expect(firstSnap).toBe(100);

      // Move slightly away - hysteresis uses exitTolerance = tolerance * 1.2
      // Base tolerance ~14px, so exit tolerance ~17px
      // 105 is 5px away from 100, should maintain snap
      const secondSnap = snappingService.snap(105, { visibleRange: { start: 0, end: 10 } });

      expect(secondSnap).toBe(100); // Should maintain snap
    });

    it('releases snap when moving beyond exit tolerance', () => {
      snappingService.beginDrag({ visibleRange: { start: 0, end: 10 } });
      snappingService.snap(102, { visibleRange: { start: 0, end: 10 } });

      // Move far away from snap point (beyond hysteresis range)
      const result = snappingService.snap(160, { visibleRange: { start: 0, end: 10 } });

      // Should release snap and not be at 100 anymore
      expect(result).not.toBe(100);
    });
  });

  // ============================================================================
  // Drag Operations
  // ============================================================================

  describe('drag operations', () => {
    it('beginDrag caches snap points', () => {
      snappingService.beginDrag({ visibleRange: { start: 0, end: 10 } });

      // Should use cached points during drag
      const result = snappingService.snap(102, { visibleRange: { start: 0, end: 10 } });

      expect(result).toBe(100);
    });

    it('endDrag clears cache and hysteresis state', () => {
      snappingService.beginDrag({ visibleRange: { start: 0, end: 10 } });
      snappingService.snap(102, { visibleRange: { start: 0, end: 10 } });

      // After endDrag, hysteresis is cleared - next snap won't maintain previous target
      snappingService.endDrag();

      // Start a new drag - should behave fresh without hysteresis from previous drag
      snappingService.beginDrag({ visibleRange: { start: 0, end: 10 } });

      // Position far from any snap point - should not snap
      const result = snappingService.snap(155, { visibleRange: { start: 0, end: 10 } });

      expect(result).toBe(155);
    });
  });

  describe('snap points from the project', () => {
    it('snaps to the edges of the project clips', () => {
      setClips({ id: 't1', start: 1, length: 4 });

      const result = snappingService.snap(105, { visibleRange: { start: 0, end: 10 } });

      expect(result).toBe(100);
    });

    it('forgets a clip removed from the project', () => {
      setClips({ id: 't1', start: 2.5, length: 1000 });

      setClips();

      // Only clip edges are asked for: a removed clip leaves nothing to snap to
      const result = snappingService.snap(255, { allowGridSnap: false, allowPlayhead: false });

      expect(result).toBe(255);
    });
  });

  // ============================================================================
  // Dynamic Tolerance
  // ============================================================================

  describe('dynamic tolerance', () => {
    it('uses base tolerance when scale is 0 or negative', () => {
      scaleManager.getScale.mockReturnValue(0);

      // Should still work with base tolerance
      const result = snappingService.snap(102, { visibleRange: { start: 0, end: 10 } });

      expect(result).toBe(100);
    });

    it('calculates tolerance based on scale', () => {
      // Tolerance is calculated dynamically based on scale using logarithmic formula
      // tolerance = baseTolerance * (0.5 + log10(scale + 1) * 0.5)
      // At scale 0.1: log10(1.1) ≈ 0.041, so tolerance ≈ 14 * (0.5 + 0.02) ≈ 7.3px
      scaleManager.getScale.mockReturnValue(0.1);
      snappingService.beginDrag({ visibleRange: { start: 0, end: 10 } });

      // At scale 0.1, tolerance is reduced - need to be closer to snap
      const result = snappingService.snap(105, { visibleRange: { start: 0, end: 10 } });

      expect(result).toBe(100);
    });
  });

  // ============================================================================
  // Scale Change Handling
  // ============================================================================

  describe('scale change handling', () => {
    it('invalidates cache when scale changes during drag', () => {
      setClips({ id: 'track-1', start: 5.0, length: 1000 });

      snappingService.beginDrag({ visibleRange: { start: 0, end: 20 } });
      snappingService.snap(495, { visibleRange: { start: 0, end: 20 } });

      mockScaleListeners.forEach(cb => cb({ scale: 0.05 }));

      getPosXFromTime.mockReturnValue(250);
      const result = snappingService.snap(245, { visibleRange: { start: 0, end: 20 } });

      expect(result).toBe(250);
      snappingService.endDrag();
    });

    it('does not invalidate cache when not dragging', () => {
      setClips({ id: 'track-1', start: 5.0, length: 1000 });

      mockScaleListeners.forEach(cb => cb({ scale: 0.05 }));

      const result = snappingService.snap(505, { visibleRange: { start: 0, end: 20 } });

      expect(result).toBe(500);
    });

    it('calculates posX at snap time using current scale', () => {
      setClips({ id: 'track-1', start: 3.0, length: 1000 });

      getPosXFromTime.mockReturnValue(300);
      const result = snappingService.snap(305, { visibleRange: { start: 0, end: 20 } });

      expect(result).toBe(300);
      expect(getPosXFromTime).toHaveBeenCalledWith(3.0);
    });
  });
});
