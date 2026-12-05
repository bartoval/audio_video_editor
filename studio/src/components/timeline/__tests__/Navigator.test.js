import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Navigator from '../Navigator.js';
import * as EventService from '../../../services/EventService';
import SnappingService from '../../../services/SnappingService';
import * as SuperZoomService from '../../../services/SuperZoomService';
import { createProject, migrateProject, project } from '../../../project';
import Mediator from '../../Mediator';

// Mock Mediator to avoid errors
vi.mock('../../Mediator', () => ({
  default: {
    registerNavigator: vi.fn(),
    fitTimelineToClips: vi.fn(),
    onClipsChanged: vi.fn(),
    onMoveFromNavigator: vi.fn(),
    onSetTimeSlice: vi.fn(),
    onStart: vi.fn(),
    onStop: vi.fn(),
    onReset: vi.fn()
  }
}));

// Mock ShortcutService
vi.mock('../../../services/ShortcutService', () => ({
  setActionHandler: vi.fn(),
  clearActionHandler: vi.fn(),
  register: vi.fn(),
  unregister: vi.fn()
}));

// Mock workspace
vi.mock('../../../services/workspace', () => ({
  getUuid: () => 'test-uuid'
}));

// Mock IndexedDB
vi.mock('../../../services/local/LocalMedia', () => ({
  audioRecord: vi.fn(async () => ({ blob: new Blob(['audio']) })),
  audioUrl: vi.fn(async id => `blob:local/${id}`)
}));

vi.mock('../../../services/local/IndexedDB', () => ({
  default: {
    get: vi.fn().mockResolvedValue(null),
    getWorkspace: vi.fn().mockResolvedValue(null)
  }
}));

// Mock PlaybackLoop
vi.mock('../../../services/playback/PlaybackLoop', () => ({
  default: {
    setOnUpdate: vi.fn(),
    setOnEndReached: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
    tick: vi.fn()
  }
}));

// Mock FetchUtils
vi.mock('../../../lib/audio/utils/FetchUtils', () => ({
  fetchWithRetry: vi.fn().mockResolvedValue({
    ok: true,
    clone: () => ({ blob: () => Promise.resolve(new Blob()) }),
    arrayBuffer: () => Promise.resolve(new ArrayBuffer(0))
  }),
  fetchAudio: vi.fn().mockResolvedValue({ duration: 30 })
}));

// Mock EventService
vi.mock('../../../services/EventService', () => {
  const listeners = new Map();
  return {
    on: vi.fn((event, callback) => {
      if (!listeners.has(event)) {
        listeners.set(event, new Set());
      }
      listeners.get(event).add(callback);
      return vi.fn(() => listeners.get(event)?.delete(callback));
    }),
    off: vi.fn((event, callback) => {
      listeners.get(event)?.delete(callback);
    }),
    emitLocal: vi.fn((event, data) => {
      const callbacks = listeners.get(event);
      if (callbacks) {
        callbacks.forEach(cb => cb(data));
      }
    }),
    _getListeners: () => listeners,
    _clearListeners: () => listeners.clear()
  };
});

const mockManifest = {
  status: 'ready',
  scalesAvailable: ['0.01', '0.02', '0.05', '0.1', '0.2'],
  scales: {
    0.01: { tileWidth: 100, tileHeight: 50, cols: 10, rows: 1 },
    0.02: { tileWidth: 100, tileHeight: 50, cols: 10, rows: 1 },
    0.05: { tileWidth: 100, tileHeight: 50, cols: 10, rows: 1 },
    0.1: { tileWidth: 100, tileHeight: 50, cols: 10, rows: 1 },
    0.2: { tileWidth: 100, tileHeight: 50, cols: 10, rows: 1 }
  }
};

const mockResponse = {
  ok: true,
  clone: () => ({ blob: () => Promise.resolve(new Blob()) }),
  arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)),
  json: () => Promise.resolve(mockManifest)
};

describe('Navigator', () => {
  let $container;
  let navigator;

  beforeEach(() => {
    // The project store is shared: each test opens an empty project
    project.load(createProject());
    global.fetch = vi.fn().mockResolvedValue(mockResponse);

    // Create container
    $container = document.createElement('div');
    document.body.appendChild($container);

    vi.clearAllMocks();
    EventService._clearListeners();
  });

  afterEach(() => {
    if (navigator) {
      navigator.$node?.remove();
    }
    $container.remove();
    vi.clearAllMocks();
  });

  describe('Rendering', () => {
    it('renders navigator with data-testid', () => {
      navigator = new Navigator($container, { inspectorPane: document.body });

      const $navigator = $container.querySelector('[data-testid="navigator-root"]');
      expect($navigator).toBeTruthy();
      expect($navigator.classList.contains('navigator')).toBe(true);
    });

    it('renders all child components', () => {
      navigator = new Navigator($container, { inspectorPane: document.body });

      // Check for minimap
      expect($container.querySelector('[data-testid="minimap"]')).toBeTruthy();

      // Check for ruler
      expect($container.querySelector('[data-testid="ruler"]')).toBeTruthy();

      // Check for tracks container
      expect($container.querySelector('[data-testid="tracks-container"]')).toBeTruthy();
    });

    it('creates timeline wrapper', () => {
      navigator = new Navigator($container, { inspectorPane: document.body });

      const $timeline = $container.querySelector('.timeline');
      expect($timeline).toBeTruthy();
    });
  });

  describe('Timeline options', () => {
    afterEach(() => {
      SnappingService.setEnabled(true);
      SuperZoomService.disable();
    });

    it('shows Snap and SuperZoom with no clip selected, in step with their services', () => {
      navigator = new Navigator($container, { inspectorPane: document.body });
      const option = name => $container.querySelector(`.timeline-options [data-option="${name}"]`);

      expect(option('snap').classList.contains('active')).toBe(true);
      option('snap').click();
      expect(SnappingService.isEnabled()).toBe(false);
      expect(option('snap').classList.contains('active')).toBe(false);

      // SuperZoom starts on
      expect(option('superzoom').getAttribute('aria-pressed')).toBe('true');
      option('superzoom').click();
      expect(SuperZoomService.isActive()).toBe(false);
      expect(option('superzoom').getAttribute('aria-pressed')).toBe('false');

      // A shortcut changes the service directly: the button follows
      SuperZoomService.enable();
      expect(option('superzoom').classList.contains('active')).toBe(true);
    });
  });

  describe('Initialization', () => {
    it('initializes with duration', async () => {
      navigator = new Navigator($container, { inspectorPane: document.body });

      const result = await navigator.init(100);

      expect(result).toBe(true);
    });

    it('fits the timeline to its clips again before showing all of it', async () => {
      navigator = new Navigator($container, { inspectorPane: document.body });
      await navigator.init(100);

      navigator.zoomToFit();

      expect(Mediator.fitTimelineToClips).toHaveBeenCalledTimes(1);
    });

    it('throws error for invalid duration', async () => {
      navigator = new Navigator($container, { inspectorPane: document.body });

      await expect(navigator.init(0)).rejects.toThrow('wrong duration');
      await expect(navigator.init(-10)).rejects.toThrow('wrong duration');
      await expect(navigator.init(NaN)).rejects.toThrow('wrong duration');
    });

    it('initializes with config', async () => {
      navigator = new Navigator($container, { inspectorPane: document.body });

      const config = {
        tracks: [],
        markers: []
      };

      const result = await navigator.init(100, config);
      expect(result).toBe(true);
    });
  });

  describe('Navigation', () => {
    beforeEach(async () => {
      navigator = new Navigator($container, { inspectorPane: document.body });
      await navigator.init(100);
    });

    it('moves to specific time', () => {
      const result = navigator.moveTo(50);

      expect(result).toBe(true);
    });

    it('updates frame during playback', () => {
      const result = navigator.updateFrame(25);

      expect(result).toBe(true);
    });
  });

  describe('Minimap', () => {
    beforeEach(async () => {
      navigator = new Navigator($container, { inspectorPane: document.body });
      await navigator.init(100);
    });

    it('renders minimap', () => {
      const $minimap = $container.querySelector('[data-testid="minimap"]');
      expect($minimap).toBeTruthy();
    });

    it('minimap shows viewport indicator', () => {
      const $viewport = $container.querySelector('.minimap-viewport');
      expect($viewport).toBeTruthy();
    });

    it('minimap shows playhead', () => {
      const $playhead = $container.querySelector('.minimap-playhead');
      expect($playhead).toBeTruthy();
    });

    it("ticks the project's markers on the minimap, and follows their changes", () => {
      const ticks = () => $container.querySelectorAll('.minimap-marker').length;
      expect(ticks()).toBe(0);

      project.execute({ type: 'marker.add', marker: { time: 30 } });
      project.execute({ type: 'marker.add', marker: { time: 60 } });
      expect(ticks()).toBe(2);

      project.undo();
      expect(ticks()).toBe(1);
    });
  });

  describe('Project', () => {
    beforeEach(async () => {
      navigator = new Navigator($container, { inspectorPane: document.body });
      await navigator.init(100);
    });

    it('draws the project open in the project store', async () => {
      project.load(
        migrateProject({
          tracks: [
            { id: 'a', groupId: 'row-1', idTrack: 'song.wav', startTime: 2, durationTime: 10 }
          ]
        }).project
      );

      await navigator.init(100);

      expect(document.querySelector('.track-content[data-zone-id="a"]')).toBeTruthy();
    });
  });

  describe('Window Resize', () => {
    beforeEach(async () => {
      navigator = new Navigator($container, { inspectorPane: document.body });
      await navigator.init(100);
    });

    it('handles resize', () => {
      expect(() => navigator.resize()).not.toThrow();
    });
  });

  describe('Track Management', () => {
    beforeEach(async () => {
      navigator = new Navigator($container, { inspectorPane: document.body });
      await navigator.init(100);
    });

    it('adds tracks to timeline', () => {
      const audioTracks = [
        { id: 'track-1', label: 'Track 1', duration: 30 },
        { id: 'track-2', label: 'Track 2', duration: 45 }
      ];

      navigator.addTracksToTimeline(audioTracks);

      // Tracks should be added (internal state, hard to verify without more exposed API)
      expect(navigator.tracks.getCount()).toBeGreaterThan(0);
    });

    it('handles empty tracks array', () => {
      expect(() => navigator.addTracksToTimeline([])).not.toThrow();
    });

    it('handles null tracks', () => {
      expect(() => navigator.addTracksToTimeline(null)).not.toThrow();
    });
  });

  describe('Thumbnails', () => {
    beforeEach(async () => {
      navigator = new Navigator($container, { inspectorPane: document.body });
      await navigator.init(100);
    });

    it('sets thumbnails loading state', () => {
      expect(() => navigator.setThumbsLoading(true)).not.toThrow();
      expect(() => navigator.setThumbsLoading(false)).not.toThrow();
    });
  });

  describe('Event Bus Subscription', () => {
    it('subscribes to timeline:addTracks on mount', () => {
      navigator = new Navigator($container, { inspectorPane: document.body });

      expect(EventService.on).toHaveBeenCalledWith('timeline:addTracks', expect.any(Function));
    });

    it('timeline:addTracks event calls addTracksToTimeline', async () => {
      navigator = new Navigator($container, { inspectorPane: document.body });
      await navigator.init(100);

      const addTracksSpy = vi.spyOn(navigator, 'addTracksToTimeline');
      const tracks = [{ id: 'track-1', label: 'Track 1', duration: 30 }];

      EventService.emitLocal('timeline:addTracks', tracks);

      expect(addTracksSpy).toHaveBeenCalledWith(tracks);
    });

    it('destroy calls unsubscribe for timeline:addTracks', async () => {
      navigator = new Navigator($container, { inspectorPane: document.body });
      await navigator.init(100);

      const listenersBefore = EventService._getListeners().get('timeline:addTracks')?.size || 0;

      navigator.destroy();

      const listenersAfter = EventService._getListeners().get('timeline:addTracks')?.size || 0;
      expect(listenersAfter).toBeLessThan(listenersBefore);
    });
  });

  describe('Snapshots', () => {
    const cleanDomForSnapshot = $element => {
      const clone = $element.cloneNode(true);

      clone.querySelectorAll('[style]').forEach($el => {
        $el.removeAttribute('style');
      });

      clone.querySelectorAll('canvas').forEach($canvas => {
        $canvas.removeAttribute('width');
        $canvas.removeAttribute('height');
      });

      return clone.innerHTML;
    };

    it('matches DOM structure after render', () => {
      navigator = new Navigator($container, { inspectorPane: document.body });

      const $navigator = $container.querySelector('[data-testid="navigator-root"]');
      expect(cleanDomForSnapshot($navigator)).toMatchSnapshot('navigator-initial-render');
    });

    it('matches DOM structure after initialization', async () => {
      navigator = new Navigator($container, { inspectorPane: document.body });
      await navigator.init(100);

      const $navigator = $container.querySelector('[data-testid="navigator-root"]');
      expect(cleanDomForSnapshot($navigator)).toMatchSnapshot('navigator-after-init');
    });

    it('matches public API shape', () => {
      navigator = new Navigator($container, { inspectorPane: document.body });

      const publicMethods = Object.getOwnPropertyNames(Object.getPrototypeOf(navigator))
        .filter(name => !name.startsWith('_') && name !== 'constructor')
        .sort();

      expect(publicMethods).toMatchSnapshot('navigator-public-api');
    });
  });
});
