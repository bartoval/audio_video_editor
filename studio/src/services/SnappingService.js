// @ts-check

/**
 * SnappingService v2 - targeted, deterministic snapping
 *
 * Principles:
 * - Target model: { time, posX, type }
 * - Cache per drag with spatial buckets for fast lookup (no O(n) scans)
 * - Context decides which target types are considered (grid/playhead/markers/tracks)
 * - Priority ordering: track-start/end > marker > playhead > grid
 */

import { getPosXFromTime } from '../lib/utils/scale.js';
import { SNAP } from '../config/constants.js';
import playbackStore from '../store/playbackStore.js';
import { project, selectors } from '../project/index.js';
import uiStore from '../store/uiStore.js';
import scaleManager from './ScaleManager.js';

const PRIORITY = {
  'track-start': 3,
  'track-end': 3,
  marker: 2,
  playhead: 1,
  grid: 0
};

const DEFAULT_CONTEXT = {
  allowGridSnap: true,
  allowTracks: true,
  allowMarkers: true,
  allowPlayhead: true,
  visibleRange: null,
  excludeTrackId: null,
  tolerance: SNAP.BASE_TOLERANCE
};

// Bucket size in pixels for spatial indexing
const BUCKET_SIZE_PX = 120;

class SnappingService {
  #isDragging = false;
  #cachedTargets = null;
  #bucketIndex = null;
  #currentlySnapped = false;
  #snappedTarget = null;
  #lastContext = { ...DEFAULT_CONTEXT };

  constructor() {
    this.#subscribeToScaleChanges();
  }

  #subscribeToScaleChanges() {
    scaleManager.onChange(() => {
      if (this.#isDragging) {
        this.#invalidateCache();
      }
    });
  }

  #invalidateCache() {
    this.#cachedTargets = null;
    this.#bucketIndex = null;
    this.#currentlySnapped = false;
    this.#snappedTarget = null;
  }

  /**
   * Snap position to nearest target
   * @param {number} posX - Position in pixels
   * @param {Object} context - Context overrides (allowGridSnap, allowTracks, allowMarkers, allowPlayhead, visibleRange, excludeTrackId, tolerance)
   * @returns {number} Snapped position (posX) or original posX if no snap
   */
  snap(posX, context = {}) {
    const mergedContext = { ...DEFAULT_CONTEXT, ...context };
    const tolerance = mergedContext.tolerance ?? SNAP.BASE_TOLERANCE;
    const cache =
      this.#isDragging && this.#cachedTargets
        ? { targets: this.#cachedTargets, buckets: this.#bucketIndex }
        : this.#buildTargets(mergedContext);

    const snapTarget = this.#findClosestSnapTarget(posX, cache, tolerance);

    if (this.#currentlySnapped && this.#snappedTarget) {
      const exitTolerance = tolerance * SNAP.HYSTERESIS_MULTIPLIER;
      const snappedPosX = this.#snappedTarget.posX;
      const distanceFromSnap = Math.abs(posX - snappedPosX);

      if (distanceFromSnap < exitTolerance) {
        return snappedPosX;
      }

      this.#currentlySnapped = false;
      this.#snappedTarget = null;
    }

    if (snapTarget) {
      this.#currentlySnapped = true;
      this.#snappedTarget = snapTarget;
      return snapTarget.posX;
    }

    this.#currentlySnapped = false;
    this.#snappedTarget = null;

    return posX;
  }

  /**
   * Begin drag operation - build cache for context
   * @param {Object} context - see DEFAULT_CONTEXT
   */
  beginDrag(context = {}) {
    this.#isDragging = true;
    this.#currentlySnapped = false;
    this.#snappedTarget = null;
    this.#lastContext = { ...DEFAULT_CONTEXT, ...context };
    const cache = this.#buildTargets(this.#lastContext);
    this.#cachedTargets = cache.targets;
    this.#bucketIndex = cache.buckets;
  }

  /**
   * End drag operation - clear cache
   */
  endDrag() {
    this.#isDragging = false;
    this.#cachedTargets = null;
    this.#bucketIndex = null;
    this.#currentlySnapped = false;
    this.#snappedTarget = null;
  }

  /** Build targets + bucket index for the given context */
  #buildTargets(context) {
    const targets = this.#addPosXToTargets(this.#collectAllSnapTargets(context));
    const buckets = new Map();

    for (const target of targets) {
      const bucket = Math.floor(target.posX / BUCKET_SIZE_PX);
      if (!buckets.has(bucket)) {
        buckets.set(bucket, []);
      }
      buckets.get(bucket).push(target);
    }

    return { targets, buckets };
  }

  /** Find closest snap target using buckets and priority */
  #findClosestSnapTarget(posX, cache, tolerance) {
    const buckets = cache.buckets;
    if (!buckets || buckets.size === 0) {
      return null;
    }

    const currentBucket = Math.floor(posX / BUCKET_SIZE_PX);
    const span = Math.ceil(tolerance / BUCKET_SIZE_PX) + 1;
    const candidates = [];

    for (let i = currentBucket - span; i <= currentBucket + span; i++) {
      const bucketItems = buckets.get(i);
      if (bucketItems) {
        candidates.push(...bucketItems);
      }
    }

    let closest = null;
    let minDistance = Infinity;

    for (const target of candidates) {
      const distance = Math.abs(target.posX - posX);
      const targetPriority = PRIORITY[target.type] ?? 0;

      if (distance > tolerance) {
        continue;
      }

      if (
        distance < minDistance ||
        (Math.abs(distance - minDistance) < 0.0001 &&
          closest &&
          targetPriority > (PRIORITY[closest.type] ?? 0))
      ) {
        minDistance = distance;
        closest = target;
      }
    }

    return closest;
  }

  /** Add posX to targets (called once when building cache) */
  #addPosXToTargets(targets) {
    return targets.map(target => ({
      ...target,
      posX: getPosXFromTime(target.time)
    }));
  }

  /** Collect the snap targets the context allows */
  #collectAllSnapTargets(context) {
    const targets = [];
    const {
      excludeTrackId,
      visibleRange,
      allowGridSnap = true,
      allowTracks = true,
      allowMarkers = true,
      allowPlayhead = true
    } = context;

    if (allowGridSnap && visibleRange) {
      targets.push(...this.#calculateGridSnaps(visibleRange.start, visibleRange.end));
    }

    if (allowPlayhead) {
      targets.push({ time: playbackStore.getState().time, type: 'playhead' });
    }

    // Clip edges and markers come straight from the project: no copy to keep in step
    const current = project.getProject();

    if (allowTracks) {
      for (const clip of Object.values(current.clips)) {
        if (clip.id !== excludeTrackId) {
          targets.push(
            { time: clip.start, type: 'track-start' },
            { time: selectors.clipEnd(clip), type: 'track-end' }
          );
        }
      }
    }

    if (allowMarkers) {
      for (const marker of current.markers) {
        targets.push({ time: marker.time, type: 'marker' });
      }
    }

    return targets;
  }

  /** Calculate grid snap points */
  #calculateGridSnaps(startTime, endTime) {
    const visibleDuration = endTime - startTime;
    const interval = this.#getAdaptiveGridInterval(SNAP.GRID_INTERVAL, visibleDuration);

    const snaps = [];
    const visibleStart = Math.max(0, startTime);
    const visibleEnd = endTime;

    let time = Math.floor(visibleStart / interval) * interval;
    const maxSnaps = 120;
    let count = 0;

    while (time <= visibleEnd && count < maxSnaps) {
      snaps.push({ time, type: 'grid' });
      time += interval;
      count++;
    }

    return snaps;
  }

  /** Adaptive grid interval to avoid too many points when zoomed out */
  #getAdaptiveGridInterval(baseInterval, visibleDuration) {
    const maxTargetPoints = 80;
    const estimatedPoints = visibleDuration / baseInterval;

    if (estimatedPoints <= maxTargetPoints) {
      return baseInterval;
    }

    const multiplier = Math.ceil(estimatedPoints / maxTargetPoints);

    return baseInterval * multiplier;
  }

  // The switch, session state in uiStore

  isEnabled() {
    return uiStore.getState().snapEnabled;
  }

  /** @param {boolean} enabled */
  setEnabled(enabled) {
    uiStore.actions.setSnapEnabled(enabled);
  }
}

const snappingService = new SnappingService();

export default snappingService;
