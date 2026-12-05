import { getTimeFromPosX } from '../../../../lib';
import { clamp } from '../../../../lib/utils/animation';
import { LIMITS, fitStretch } from '../../../../project/model';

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

  /** The press that starts the drag */
  onDragStart(_posX) {}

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
  }
}

/**
 * Dragging a clip's edge stretches it: the new length over the length of its region
 * of the library audio is the stretch, applied (rendered) when the drag ends. The edge follows
 * the pointer; let go, it settles on the nearest stretch the project keeps (steps of 0.01)
 */
export class ResizeDragStrategy extends DragStrategy {
  /** Stretch the drag has reached, as dragged; null until it moves */
  #stretchFactor = null;
  /** The left edge is dragged: the end stays where it is */
  #isLeft = false;
  /** Seconds from the pointer to the edge it grabbed: the edge moves as much as the pointer */
  #grab = 0;

  constructor(presenter, stretchOverlay = null) {
    super(presenter);
    this.stretchOverlay = stretchOverlay;
  }

  canHandle() {
    return this.presenter.getIsTransforming();
  }

  /**
   * The edge pressed, the nearer one, and where on it
   * @param {number} posX
   */
  onDragStart(posX) {
    const time = getTimeFromPosX(posX);
    const startTime = this.presenter.getStart();
    const endTime = this.presenter.getEnd();
    this.#isLeft = time - startTime < endTime - time;
    this.#grab = this.#isLeft ? time - startTime : endTime - time;
  }

  onDrag(posX) {
    const edge = getTimeFromPosX(posX) + (this.#isLeft ? -this.#grab : this.#grab);
    const endTime = this.presenter.getEnd();
    const wanted = this.#isLeft ? endTime - edge : edge - this.presenter.getStart();
    const sourceDuration = this.presenter.getSourceDuration();
    const stretchFactor = clamp(wanted / sourceDuration, LIMITS.MIN_STRETCH, LIMITS.MAX_STRETCH);
    const duration = sourceDuration * stretchFactor;
    this.#stretchFactor = stretchFactor;

    // The left edge moves the start; the right one keeps it
    if (this.#isLeft) {
      this.presenter.setStart(endTime - duration);
    }

    this.presenter.setDuration(duration);

    if (this.stretchOverlay) {
      this.stretchOverlay.show(this.#isLeft ? 'start' : 'end');
      this.stretchOverlay.update(fitStretch(stretchFactor), duration);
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

    // The edge settles on the stretch kept; a left edge keeps the end where it is
    const stretch = fitStretch(stretchFactor);
    const duration = this.presenter.getSourceDuration() * stretch;
    if (this.#isLeft) {
      this.presenter.setStart(this.presenter.getEnd() - duration);
    }
    this.presenter.setDuration(duration);

    // The project takes the stretch (and the new start of a left edge) in one step
    this.presenter.commitStretch(stretch);
  }
}

export default class DragCoordinator {
  constructor(strategies) {
    this.strategies = strategies;
    this.activeStrategy = null;
  }

  /** @param {number} [posX] - where the press was */
  start(posX = 0) {
    this.activeStrategy = this.strategies.find(strategy => strategy.canHandle()) || null;
    this.activeStrategy?.onDragStart(posX);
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
