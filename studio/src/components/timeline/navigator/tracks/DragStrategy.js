import { getTimeFromPosX } from '../../../../lib';
import { fitStretch } from '../../../../project/model';

/**
 * DragStrategy - Strategy pattern for track drag operations
 *
 * Each strategy handles a specific drag mode:
 * - MoveDragStrategy: moving track position
 * - ResizeDragStrategy: resizing/stretching track
 */

class DragStrategy {
  constructor(presenter) {
    this.presenter = presenter;
  }

  canHandle() {
    return false;
  }

  onDrag(_posX, _posY) {
    throw new Error('onDrag must be implemented');
  }

  onDragEnd() {}
}

export class MoveDragStrategy extends DragStrategy {
  canHandle() {
    return this.presenter.getIsMoving();
  }

  onDrag(posX) {
    this.presenter.moveTo(posX);
    this.presenter.blob.moveTo(this.presenter.getStart());
  }
}

/**
 * Dragging a clip's edge stretches it: the new length over the length of its region
 * of the library audio is the stretch, applied (rendered) when the drag ends
 */
export class ResizeDragStrategy extends DragStrategy {
  /** Stretch the drag has reached; null until it moves */
  #stretchFactor = null;

  constructor(presenter, stretchOverlay = null) {
    super(presenter);
    this.stretchOverlay = stretchOverlay;
  }

  canHandle() {
    return this.presenter.getIsTransforming();
  }

  onDrag(posX) {
    const time = getTimeFromPosX(posX);
    const startTime = this.presenter.getStart();
    const endTime = this.presenter.getEnd();
    const minStartTime = startTime + getTimeFromPosX(50);
    const maxEndTime = endTime - getTimeFromPosX(50);
    const hookOffset = getTimeFromPosX(0);
    const isLeft = time <= maxEndTime;

    if (!isLeft && time < minStartTime) {
      return;
    }

    const wanted = isLeft ? endTime - time + hookOffset : time - startTime;
    const sourceDuration = this.presenter.getSourceDuration();
    const stretchFactor = fitStretch(wanted / sourceDuration);
    const duration = sourceDuration * stretchFactor;
    this.#stretchFactor = stretchFactor;

    // The left edge moves the start; the right one keeps it
    if (isLeft) {
      this.presenter.setStart(endTime - duration);
    }

    this.presenter.setDuration(duration);

    if (this.stretchOverlay) {
      this.stretchOverlay.show();
      this.stretchOverlay.update(stretchFactor, duration);
    }
  }

  onDragEnd() {
    if (this.stretchOverlay) {
      this.stretchOverlay.hide();
    }

    const stretchFactor = this.#stretchFactor;
    this.#stretchFactor = null;

    // A click on the handle stretches nothing
    if (stretchFactor === null) {
      return;
    }

    // The project takes the stretch (and the new start of a left edge) in one step
    this.presenter.commitStretch(stretchFactor);
  }
}

export default class DragCoordinator {
  constructor(strategies) {
    this.strategies = strategies;
    this.activeStrategy = null;
  }

  start() {
    this.activeStrategy = this.strategies.find(strategy => strategy.canHandle()) || null;
  }

  drag(posX, posY) {
    if (!this.activeStrategy) {
      this.activeStrategy = this.strategies.find(strategy => strategy.canHandle()) || null;
    }

    this.activeStrategy?.onDrag(posX, posY);
  }

  dragEnd() {
    this.activeStrategy?.onDragEnd();
    this.activeStrategy = null;
  }
}
