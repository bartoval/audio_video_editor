import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../../../../config/constants', () => ({
  TRACK_ACTION: { CUT: 'cut' },
  CUT_STATE: { ACTIVE: 'active', READY: 'ready', IDLE: 'idle' }
}));

vi.mock('../../../../../lib', () => ({
  generateUuid: vi.fn(() => 'test-uuid'),
  getTimeFromPosX: vi.fn(posX => posX / 10)
}));

vi.mock('../../../../../store/uiStore', () => ({
  default: {
    actions: {},
    subscribe: vi.fn().mockReturnValue(vi.fn()),
    getState: vi.fn().mockReturnValue({})
  }
}));

vi.mock('../../../../../services/CutService', () => ({
  isActive: vi.fn().mockReturnValue(false),
  getState: vi.fn().mockReturnValue('idle'),
  setStart: vi.fn().mockReturnValue(true),
  setEnd: vi.fn().mockReturnValue(true),
  updateEnd: vi.fn(),
  cancel: vi.fn(),
  deactivate: vi.fn()
}));

vi.mock('../../../../../services/SnappingService', () => ({
  default: {
    snap: vi.fn(posX => posX),
    beginDrag: vi.fn(),
    endDrag: vi.fn()
  }
}));

let TracksEventHandler;
let CutService;

describe('TracksEventHandler', () => {
  let handler;
  let mockContainer;
  let mockController;
  let $tracks;
  let mockZone;

  beforeAll(async () => {
    TracksEventHandler = (await import('../TracksEventHandler')).default;
    CutService = await import('../../../../../services/CutService');
  });

  beforeEach(() => {
    $tracks = document.createElement('div');
    $tracks.className = 'tracks';
    document.body.appendChild($tracks);

    mockZone = {
      getId: vi.fn().mockReturnValue('zone-1'),
      getStart: vi.fn().mockReturnValue(0),
      getEnd: vi.fn().mockReturnValue(10),
      getRoot: vi.fn().mockReturnValue(document.createElement('div')),
      dragStart: vi.fn(),
      dragStop: vi.fn(),
      drag: vi.fn()
    };

    mockContainer = {
      getPosXFromClientX: vi.fn(clientX => clientX),
      applyTool: vi.fn().mockReturnValue(false),
      splitAt: vi.fn(),
      select: vi.fn(),
      revealSelection: vi.fn(),
      clone: vi.fn(),
      remove: vi.fn(),
      addFromLibrary: vi.fn(),
      commitMove: vi.fn()
    };

    mockController = {
      getChild: vi.fn().mockReturnValue(mockZone),
      getSelected: vi.fn().mockReturnValue(null),
      getPosX: vi.fn().mockReturnValue(0),
      getGroupAtY: vi.fn().mockReturnValue({ group: null, isNewRow: false, insertBefore: null }),
      getGroups: vi.fn().mockReturnValue([])
    };

    handler = new TracksEventHandler(mockContainer, mockController, $tracks);
  });

  afterEach(() => {
    handler?.destroy();
    $tracks?.remove();
    vi.clearAllMocks();
  });

  describe('initialization', () => {
    it('creates handler and binds events', () => {
      expect(handler).toBeTruthy();
    });

    it('binds dragover event', () => {
      const event = new Event('dragover');
      event.preventDefault = vi.fn();

      $tracks.dispatchEvent(event);

      expect(event.preventDefault).toHaveBeenCalled();
    });
  });

  describe('mousedown handling', () => {
    it('ignores click without zone target', () => {
      const event = new PointerEvent('pointerdown', { pointerId: 1, clientX: 100, bubbles: true });

      $tracks.dispatchEvent(event);

      expect(mockContainer.select).not.toHaveBeenCalled();
    });

    it('handles click on zone in normal mode', () => {
      const $zone = document.createElement('div');
      $zone.setAttribute('data-zone-id', 'zone-1');
      $tracks.appendChild($zone);

      const event = new PointerEvent('pointerdown', { pointerId: 1, clientX: 100, bubbles: true });
      Object.defineProperty(event, 'target', { value: $zone });

      $zone.dispatchEvent(event);

      expect(mockController.getChild).toHaveBeenCalledWith('zone-1');
    });

    it('gives the clicked clip to the active tool, without selecting it', () => {
      mockContainer.applyTool.mockReturnValue(true);

      const $zone = document.createElement('div');
      $zone.setAttribute('data-zone-id', 'zone-1');
      $tracks.appendChild($zone);

      const event = new PointerEvent('pointerdown', { pointerId: 1, clientX: 100, bubbles: true });

      $zone.dispatchEvent(event);

      expect(mockContainer.applyTool).toHaveBeenCalledWith(mockZone, 100);
      expect(mockZone.dragStart).not.toHaveBeenCalled();
    });
  });

  describe('cut mode handling', () => {
    beforeEach(() => {
      CutService.isActive.mockReturnValue(true);
    });

    afterEach(() => {
      CutService.isActive.mockReturnValue(false);
      CutService.getState.mockReturnValue('idle');
    });

    it('cancels cut when in ready state', () => {
      CutService.getState.mockReturnValue('ready');

      const $zone = document.createElement('div');
      $zone.setAttribute('data-zone-id', 'zone-1');
      $tracks.appendChild($zone);

      const event = new PointerEvent('pointerdown', { pointerId: 1, clientX: 100, bubbles: true });
      $zone.dispatchEvent(event);

      expect(CutService.cancel).toHaveBeenCalled();
    });
  });

  describe('drag handling', () => {
    it('starts move drag on zone body click', () => {
      const $zone = document.createElement('div');
      $zone.setAttribute('data-zone-id', 'zone-1');
      $tracks.appendChild($zone);

      const event = new PointerEvent('pointerdown', { pointerId: 1, clientX: 100, bubbles: true });
      $zone.dispatchEvent(event);

      expect(mockZone.dragStart).toHaveBeenCalledWith('move', 100);
    });

    it('starts resize drag on hook click', () => {
      const $zone = document.createElement('div');
      $zone.setAttribute('data-zone-id', 'zone-1');
      const $hook = document.createElement('div');
      $hook.className = 'hook-resize';
      $zone.appendChild($hook);
      $tracks.appendChild($zone);

      const event = new PointerEvent('pointerdown', { pointerId: 1, clientX: 100, bubbles: true });
      Object.defineProperty(event, 'target', { value: $hook });

      $hook.dispatchEvent(event);

      expect(mockZone.dragStart).toHaveBeenCalledWith('resize');
    });

    it('adds dragging class during move', () => {
      const $zone = document.createElement('div');
      $zone.setAttribute('data-zone-id', 'zone-1');
      $tracks.appendChild($zone);

      const event = new PointerEvent('pointerdown', { pointerId: 1, clientX: 100, bubbles: true });
      $zone.dispatchEvent(event);

      expect($tracks.classList.contains('dragging')).toBe(true);
    });

    it('removes dragging class on drag end', () => {
      const $zone = document.createElement('div');
      $zone.setAttribute('data-zone-id', 'zone-1');
      $tracks.appendChild($zone);

      const mousedown = new PointerEvent('pointerdown', {
        pointerId: 1,
        clientX: 100,
        bubbles: true
      });
      $zone.dispatchEvent(mousedown);

      const mouseup = new PointerEvent('pointerup', { pointerId: 1, clientX: 150, bubbles: true });
      document.dispatchEvent(mouseup);

      expect($tracks.classList.contains('dragging')).toBe(false);
    });

    it('hands the dropped place and the row under the pointer to the project on release', () => {
      const $zone = document.createElement('div');
      $zone.setAttribute('data-zone-id', 'zone-1');
      $tracks.appendChild($zone);
      const target = { group: document.createElement('div'), isNewRow: false, insertBefore: null };
      mockController.getGroupAtY.mockReturnValue(target);

      $zone.dispatchEvent(
        new PointerEvent('pointerdown', { pointerId: 1, clientX: 100, bubbles: true })
      );
      document.dispatchEvent(
        new PointerEvent('pointerup', { pointerId: 1, clientX: 150, clientY: 40, bubbles: true })
      );

      expect(mockZone.dragStop).toHaveBeenCalled();
      expect(mockContainer.commitMove).toHaveBeenCalledWith(mockZone, target);
    });
  });

  describe('drop handling', () => {
    it('handles track drop from library', () => {
      const trackData = { id: 'track-1', label: 'Test Track', duration: 30 };

      const $zones = document.createElement('div');
      $zones.className = 'zones';
      $zones.setAttribute('data-zone-group', 'row-1');
      $tracks.appendChild($zones);

      const event = new Event('drop', { bubbles: true });
      event.preventDefault = vi.fn();
      event.stopPropagation = vi.fn();
      event.dataTransfer = {
        getData: vi.fn().mockReturnValue(JSON.stringify(trackData))
      };
      Object.defineProperty(event, 'clientX', { value: 100 });
      Object.defineProperty(event, 'target', { value: $zones });

      $zones.dispatchEvent(event);

      expect(mockContainer.addFromLibrary).toHaveBeenCalledWith([trackData], {
        start: 10,
        rowId: 'row-1'
      });
    });

    it('handles multiple track drop', () => {
      const tracksData = [
        { id: 'track-1', label: 'Track 1', duration: 30 },
        { id: 'track-2', label: 'Track 2', duration: 20 }
      ];

      const $zones = document.createElement('div');
      $zones.className = 'zones';
      $tracks.appendChild($zones);

      const event = new Event('drop', { bubbles: true });
      event.preventDefault = vi.fn();
      event.stopPropagation = vi.fn();
      event.dataTransfer = {
        getData: vi.fn().mockReturnValue(JSON.stringify(tracksData))
      };
      Object.defineProperty(event, 'clientX', { value: 100 });
      Object.defineProperty(event, 'target', { value: $zones });

      $zones.dispatchEvent(event);

      expect(mockContainer.addFromLibrary).toHaveBeenCalledWith(tracksData, expect.anything());
    });

    it('ignores drop with empty data', () => {
      const event = new Event('drop', { bubbles: true });
      event.preventDefault = vi.fn();
      event.stopPropagation = vi.fn();
      event.dataTransfer = {
        getData: vi.fn().mockReturnValue('')
      };

      $tracks.dispatchEvent(event);

      expect(mockContainer.addFromLibrary).not.toHaveBeenCalled();
    });

    it('ignores drop with invalid JSON', () => {
      const event = new Event('drop', { bubbles: true });
      event.preventDefault = vi.fn();
      event.stopPropagation = vi.fn();
      event.dataTransfer = {
        getData: vi.fn().mockReturnValue('not-json')
      };

      $tracks.dispatchEvent(event);

      expect(mockContainer.addFromLibrary).not.toHaveBeenCalled();
    });

    it('puts songs dropped outside the rows on new rows', () => {
      const trackData = { id: 'track-1', label: 'Test Track', duration: 30 };

      const event = new Event('drop', { bubbles: true });
      event.preventDefault = vi.fn();
      event.stopPropagation = vi.fn();
      event.dataTransfer = {
        getData: vi.fn().mockReturnValue(JSON.stringify(trackData))
      };
      Object.defineProperty(event, 'clientX', { value: 100 });
      Object.defineProperty(event, 'target', { value: $tracks });

      $tracks.dispatchEvent(event);

      expect(mockContainer.addFromLibrary).toHaveBeenCalledWith([trackData], {
        start: 10,
        rowId: null
      });
    });
  });

  describe('selection', () => {
    it('selects zone on click if not selected, revealing it in the Inspector', () => {
      mockController.getSelected.mockReturnValue(null);

      const $zone = document.createElement('div');
      $zone.setAttribute('data-zone-id', 'zone-1');
      $tracks.appendChild($zone);

      const event = new PointerEvent('pointerdown', { pointerId: 1, clientX: 100, bubbles: true });
      $zone.dispatchEvent(event);

      expect(mockContainer.select).toHaveBeenCalledWith('zone-1', { reveal: true });
    });

    it('does not re-select an already selected zone, but still reveals it', () => {
      mockController.getSelected.mockReturnValue({ getId: () => 'zone-1' });

      const $zone = document.createElement('div');
      $zone.setAttribute('data-zone-id', 'zone-1');
      $tracks.appendChild($zone);

      const event = new PointerEvent('pointerdown', { pointerId: 1, clientX: 100, bubbles: true });
      $zone.dispatchEvent(event);

      expect(mockContainer.select).not.toHaveBeenCalled();
      expect(mockContainer.revealSelection).toHaveBeenCalledTimes(1);
    });
  });

  describe('destroy', () => {
    it('cleans up event listeners and state', () => {
      handler.destroy();

      expect(handler).toBeTruthy();
    });

    it('stops active drag on destroy', () => {
      const $zone = document.createElement('div');
      $zone.setAttribute('data-zone-id', 'zone-1');
      $tracks.appendChild($zone);

      const event = new PointerEvent('pointerdown', { pointerId: 1, clientX: 100, bubbles: true });
      $zone.dispatchEvent(event);

      handler.destroy();

      expect(mockZone.dragStop).toHaveBeenCalled();
    });
  });
});
