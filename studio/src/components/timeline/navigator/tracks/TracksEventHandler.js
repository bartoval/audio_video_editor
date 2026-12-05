// @ts-check

import { CUT_STATE } from '../../../../config/constants';
import { getTimeFromPosX, getPosXFromTime } from '../../../../lib';
import * as CutService from '../../../../services/CutService';
import SnappingService from '../../../../services/SnappingService';
import { findTrackEdgeSnap, buildTrackEdges } from './SnapCalculator';
import { startDrag } from '../../../../ui';

/**
 * TracksEventHandler - Tool-first event handling for tracks
 */
export default class TracksEventHandler {
  static SNAP_TOLERANCE_PX = 15;
  #container = null;
  #controller = null;
  #$tracks = null;

  #activeDragZone = null;
  #isMoveDrag = false;
  #$rowDropIndicator = null;

  #pendingPosX = null;
  #pendingClientY = null;
  #pendingUseSnap = true;
  #snapRaf = null;
  #pendingCutAction = null;
  /** @type {(() => void) | null} */
  #cancelDrag = null;
  /** @type {(() => void) | null} */
  #cancelCutDrag = null;
  #prevDragPosX = null;
  #dragClickOffsetPx = 0;

  constructor(container, controller, $tracks) {
    this.#container = container;
    this.#controller = controller;
    this.#$tracks = $tracks;
    this.#bindEvents();
  }

  #bindEvents() {
    this.#$tracks.addEventListener('dragover', event => event.preventDefault());
    this.#$tracks.addEventListener('drop', this.#handleDrop);
    this.#$tracks.addEventListener('pointerdown', this.#handlePointerDown);
    this.#$tracks.addEventListener('dblclick', this.#handleDblClick);
  }

  #handlePointerDown = event => {
    event.preventDefault();
    event.stopPropagation();

    const $node = event.target;
    const $zoneNode = $node.closest('[data-zone-id]');
    const id = $zoneNode?.getAttribute('data-zone-id');

    if (!id) {
      return;
    }

    const clickedZone = this.#controller.getChild(id);

    if (!clickedZone) {
      return;
    }

    const posX = this.#container.getPosXFromClientX(event.clientX);

    if (CutService.isActive()) {
      this.#handleCutModeClick(clickedZone, posX, event);

      return;
    }

    // Split, Duplicate, Mute, Delete: the clicked clip, whichever it is; the tool stays on
    if (this.#container.applyTool(clickedZone, posX)) {
      return;
    }

    this.#handleNormalMouseDown(id, clickedZone, posX, $node, event);
  };

  #handleCutModeClick(clickedZone, posX, event) {
    const cutState = CutService.getState();

    if (cutState === CUT_STATE.READY) {
      CutService.cancel();

      return;
    }

    if (cutState === CUT_STATE.ACTIVE) {
      this.#pendingCutAction = {
        zone: clickedZone,
        posX,
        clientX: event.clientX,
        event
      };

      requestAnimationFrame(() => {
        if (!this.#pendingCutAction) {
          return;
        }

        const { zone, posX: actionPosX, clientX, event: downEvent } = this.#pendingCutAction;
        this.#pendingCutAction = null;

        if (CutService.setStart(actionPosX, zone, clientX)) {
          this.#container.select(zone.getId());
          // No pointer capture: dblclick on a clip must keep the clip as its target
          this.#cancelCutDrag = startDrag(downEvent, {
            capture: false,
            onMove: this.#handleCutDrag,
            onEnd: this.#handleCutEnd
          });
        }
      });

      return;
    }
  }

  #handleDblClick = event => {
    if (!CutService.isActive()) {
      return;
    }

    const $node = event.target;
    const $zoneNode = $node.closest('[data-zone-id]');
    const id = $zoneNode?.getAttribute('data-zone-id');

    if (!id) {
      return;
    }

    const clickedZone = this.#controller.getChild(id);

    if (!clickedZone) {
      return;
    }

    this.#pendingCutAction = null;

    const posX = this.#container.getPosXFromClientX(event.clientX);
    this.#handleCutDoubleClick(clickedZone, posX);
  };

  #handleCutDrag = event => {
    event.preventDefault();
    const posX = this.#container.getPosXFromClientX(event.clientX);
    CutService.updateEnd(posX, event.clientX);
  };

  #handleCutEnd = ({ event, cancelled }) => {
    this.#cancelCutDrag = null;

    if (cancelled || !event) {
      return;
    }

    event.preventDefault();

    const posX = this.#container.getPosXFromClientX(event.clientX);

    if (!CutService.setEnd(posX, event.clientX)) {
      return;
    }
  };

  #handleCutDoubleClick(clickedZone, posX) {
    const clickTime = getTimeFromPosX(posX);
    const trackStart = clickedZone.getStart();
    const trackEnd = clickedZone.getEnd();

    if (clickTime <= trackStart || clickTime >= trackEnd) {
      return;
    }

    // A double-click in Cut splits there; the cut tool stays on
    this.#container.splitAt(clickedZone, posX);
  }

  #handleNormalMouseDown(id, clickedZone, posX, $node, event) {
    const previousZone = this.#controller.getSelected();

    // A drag still open (e.g. its pointerup was lost) ends before the new one starts
    this.#cancelDrag?.();

    this.#activeDragZone = clickedZone;

    if ($node.classList.contains('hook-resize')) {
      clickedZone.dragStart('resize', posX);
      this.#isMoveDrag = false;
    } else {
      clickedZone.dragStart('move', posX);
      this.#dragClickOffsetPx = posX - (clickedZone.getStartPosX?.() ?? 0);
      this.#isMoveDrag = true;
      this.#$tracks.classList.add('dragging');
    }

    SnappingService.beginDrag({
      excludeTrackId: clickedZone.getId?.(),
      visibleRange: {
        start: getTimeFromPosX(this.#controller.getPosX()),
        end: getTimeFromPosX(this.#controller.getPosX() + this.#$tracks.clientWidth)
      },
      allowGridSnap: false,
      allowTracks: true,
      allowMarkers: false,
      allowPlayhead: false,
      tolerance: TracksEventHandler.SNAP_TOLERANCE_PX
    });

    // No pointer capture: dblclick on a clip must keep the clip as its target
    this.#cancelDrag = startDrag(event, {
      capture: false,
      onMove: this.#handleDrag,
      onEnd: this.#handleDragEnd
    });

    if (previousZone === null || String(previousZone.getId()) !== id) {
      this.#container.select(id, { reveal: true });
    } else {
      this.#container.revealSelection();
    }
  }

  #handleDrag = event => {
    event.preventDefault();
    event.stopPropagation();

    if (!this.#activeDragZone) {
      return;
    }

    const posX = this.#container.getPosXFromClientX(event.clientX);
    this.#pendingPosX = posX;
    this.#pendingClientY = event.clientY;
    this.#pendingUseSnap = SnappingService.isEnabled();

    if (!this.#snapRaf) {
      this.#snapRaf = requestAnimationFrame(this.#flushDragFrame);
    }
  };

  #handleDragEnd = ({ event, cancelled }) => {
    this.#cancelDrag = null;
    event?.preventDefault();
    event?.stopPropagation();

    // Apply the last pending move, so the clip lands where the pointer was released
    if (this.#snapRaf) {
      cancelAnimationFrame(this.#snapRaf);
      this.#flushDragFrame();
    }

    const zone = this.#activeDragZone;
    this.#activeDragZone = null;

    if (zone) {
      // An edge drag hands its stretch to the project here
      zone.dragStop();

      if (this.#isMoveDrag) {
        // An interrupted drag (window blur, pointer cancel) has no drop row: keep the clip's row
        const target = !cancelled && event ? this.#controller.getGroupAtY(event.clientY) : null;
        this.#container.commitMove(zone, target);
      }
    }

    this.#isMoveDrag = false;
    this.#prevDragPosX = null;
    this.#$tracks.classList.remove('dragging');
    this.#hideRowDropIndicator();
    SnappingService.endDrag();
  };

  #handleDrop = event => {
    event.preventDefault();
    event.stopPropagation();

    const rawData = event.dataTransfer.getData('text/plain');

    if (!rawData) {
      return;
    }

    let parsed;

    try {
      parsed = JSON.parse(rawData);
    } catch {
      return;
    }

    const tracks = Array.isArray(parsed) ? parsed : [parsed];

    if (tracks.length === 0) {
      return;
    }

    const dropTime = getTimeFromPosX(this.#container.getPosXFromClientX(event.clientX));
    const $target = event.target;
    const $zones = $target.closest('.zones');
    const $zoneContainer = $target.closest('.zone-container');
    const $tracksEl = $target.closest('.tracks');

    if (!$zones && !$zoneContainer && !$tracksEl) {
      return;
    }

    // Dropped on a row: all of them there; elsewhere each on a new row
    this.#container.addFromLibrary(tracks, {
      start: dropTime,
      rowId: $zones?.getAttribute('data-zone-group') ?? null
    });
  };

  #createRowDropIndicator() {
    this.#$rowDropIndicator = document.createElement('div');
    this.#$rowDropIndicator.className = 'row-drop-indicator';
    this.#$tracks.appendChild(this.#$rowDropIndicator);
  }

  #updateRowDropIndicator(clientY) {
    if (!this.#$rowDropIndicator) {
      this.#createRowDropIndicator();
    }

    const { group, isNewRow, insertBefore } = this.#controller.getGroupAtY(clientY);
    const currentGroup = this.#activeDragZone.getRoot().parentNode;

    if (group === currentGroup && !isNewRow) {
      this.#$rowDropIndicator.classList.remove('visible');

      return;
    }

    this.#$rowDropIndicator.classList.add('visible');

    if (isNewRow) {
      this.#$rowDropIndicator.classList.add('new-row');
      this.#$rowDropIndicator.classList.remove('existing-row');

      if (insertBefore) {
        const rect = insertBefore.getBoundingClientRect();
        const tracksRect = this.#$tracks.getBoundingClientRect();
        this.#$rowDropIndicator.style.top = `${rect.top - tracksRect.top - 2}px`;
      } else {
        const groups = this.#controller.getGroups();

        if (groups.length > 0) {
          const lastRect = groups[groups.length - 1].getBoundingClientRect();
          const tracksRect = this.#$tracks.getBoundingClientRect();
          this.#$rowDropIndicator.style.top = `${lastRect.bottom - tracksRect.top + 5}px`;
        }
      }
    } else if (group) {
      this.#$rowDropIndicator.classList.add('existing-row');
      this.#$rowDropIndicator.classList.remove('new-row');

      const rect = group.getBoundingClientRect();
      const tracksRect = this.#$tracks.getBoundingClientRect();
      this.#$rowDropIndicator.style.top = `${rect.top - tracksRect.top}px`;
      this.#$rowDropIndicator.style.height = `${rect.height}px`;
    }
  }

  #hideRowDropIndicator() {
    this.#$rowDropIndicator?.classList.remove('visible');
  }

  #flushDragFrame = () => {
    this.#snapRaf = null;

    if (!this.#activeDragZone || this.#pendingPosX === null) {
      return;
    }

    const useSnap = this.#pendingUseSnap;
    const posX = this.#pendingPosX;
    const clientY = this.#pendingClientY;

    let finalPosX = posX;

    if (useSnap) {
      const durationTime = this.#activeDragZone.getDuration?.() ?? 0;
      const durationPx = getPosXFromTime(durationTime);
      const actualStartPx = posX - this.#dragClickOffsetPx;
      const trackCount = this.#container.getNumTracks?.() ?? this.#controller.getNumTracks?.() ?? 0;
      const activeId = this.#activeDragZone?.getId?.();
      const edges = buildTrackEdges(this.#controller, trackCount, activeId, getPosXFromTime);

      const snapTarget = findTrackEdgeSnap(
        edges,
        actualStartPx,
        durationPx,
        TracksEventHandler.SNAP_TOLERANCE_PX,
        this.#prevDragPosX
      );

      if (snapTarget) {
        finalPosX = snapTarget.newStartPx + this.#dragClickOffsetPx;
      }
    }

    this.#activeDragZone.drag(finalPosX, 0);
    this.#prevDragPosX = finalPosX - this.#dragClickOffsetPx;

    if (this.#isMoveDrag) {
      this.#updateRowDropIndicator(clientY);
    }

    this.#pendingPosX = null;
    this.#pendingClientY = null;
  };

  destroy() {
    this.#cancelDrag?.();
    this.#cancelCutDrag?.();

    if (this.#activeDragZone) {
      this.#activeDragZone.dragStop();
      this.#activeDragZone = null;
    }

    if (this.#snapRaf) {
      cancelAnimationFrame(this.#snapRaf);
      this.#snapRaf = null;
    }

    this.#pendingCutAction = null;

    if (this.#$tracks) {
      this.#$tracks.removeEventListener('pointerdown', this.#handlePointerDown);
      this.#$tracks.removeEventListener('drop', this.#handleDrop);
      this.#$tracks.removeEventListener('dblclick', this.#handleDblClick);
    }

    if (this.#$rowDropIndicator) {
      this.#$rowDropIndicator.remove();
      this.#$rowDropIndicator = null;
    }

    this.#container = null;
    this.#controller = null;
    this.#$tracks = null;
  }
}
