import { getTimeFromPosX, getPosXFromTime } from '../../../../lib';
import SnappingService from '../../../../services/SnappingService';
import { LABEL } from '../../../../config/constants';
import ConfirmModal from '../../../core/ConfirmModal';
import { MarkerList } from './index';
import { createMarkerLayer } from './view';
import { project } from '../../../../project';
import { newId } from '../../../../project/model';

/**
 * MarkerController - the markers of the project (points in time) on the timeline
 *
 * It draws the markers of the project store (ADR 008) and turns clicks, drags and the
 * clear button into commands.
 */
export default class MarkerController {
  #onMove = null;
  #onScrubberMove = null;
  #onChange = null;
  #onSelect = null;
  /** @type {(() => void) | null} */
  #unsubscribeProject = null;
  /** @type {object[] | null} the project's markers last drawn */
  #shown = null;

  constructor($parent, callbacks = {}) {
    this.#onMove = callbacks.onMove || (() => {});
    this.#onScrubberMove = callbacks.onScrubberMove || (() => {});
    this.#onChange = callbacks.onChange || (() => {});
    this.#onSelect = callbacks.onSelect || (() => {});

    this.items = new MarkerList();
    this.view = createMarkerLayer($parent);
    this.ruler = null;

    this.#bindEvents();
  }

  #bindEvents() {
    this.view.bind({
      onMarkerClick: id => this.#handleMarkerClick(id),
      onMarkerRightClick: id => this.remove(id),
      onMarkerDrag: (id, posX) => this.#handleMarkerDrag(id, posX),
      onLayerClick: posX => this.#handleLayerClick(posX),
      onClearClick: () => this.#handleClearClick()
    });
  }

  #handleMarkerClick(id) {
    this.select(id);
  }

  #handleLayerClick(clientX) {
    const posX = this.#getPosX(clientX);

    this.addAt(posX);
  }

  async #handleClearClick() {
    const count = this.items.count();

    if (!count) {
      return;
    }

    const confirmed = await ConfirmModal.show({
      title: LABEL.MARKERS_CLEAR_TITLE,
      message: LABEL.MARKERS_CLEAR_MESSAGE(count),
      confirmText: LABEL.REMOVE,
      danger: true
    });

    if (confirmed) {
      this.removeAll();
    }
  }

  #handleMarkerDrag(id, posX) {
    const snappedPosX = SnappingService.snap(posX);
    const time = getTimeFromPosX(snappedPosX);

    this.edit(id, { time });
  }

  #getPosX(clientX) {
    const rect = this.view.el.getBoundingClientRect();

    return clientX - rect.left + this.ruler.getPosX();
  }

  /**
   * Show the markers of the open project and follow them
   * @param {Object} ruler
   */
  init(ruler) {
    this.ruler = ruler;
    this.#unsubscribeProject?.();
    this.#unsubscribeProject = project.subscribe(current => this.#follow(current.markers));
    this.#shown = null;
    this.#follow(project.getProject().markers);

    return true;
  }

  /** The project's markers changed: draw them, keeping the selected one if it is still there */
  #follow(markers) {
    if (markers === this.#shown) {
      return;
    }

    this.#shown = markers;
    const selectedId = this.items.getSelected()?.getId();
    this.items.fromJSON(markers);

    if (selectedId) {
      this.items.select(selectedId);
    }

    this.#render();
    this.#onChange();
  }

  /**
   * Change the markers: the commands `fn` sends are one undo step
   * @param {string} label
   * @param {() => void} fn
   */
  #change(label, fn) {
    const result = project.transaction(label, fn);

    if (!result.ok) {
      console.warn('[MarkerController]', result.error);
      // A dragged pin goes back where the project has it
      this.#render();
    }

    return result.ok;
  }

  /** @param {Object} config - { time, label?, type? } */
  add(config) {
    const id = config.id ?? newId();
    const added = this.#change('Add marker', () => {
      project.execute({ type: 'marker.add', marker: { ...config, id } });
    });

    return added ? this.items.get(id) : null;
  }

  addAt(posX) {
    const snappedPosX = SnappingService.snap(posX);
    const time = getTimeFromPosX(snappedPosX);

    if (this.items.getAtTime(time, 0.1)) {
      return null;
    }

    const placed = this.items.all().filter(marker => marker.getType() !== 'scene').length;

    return this.add({ time, label: LABEL.MARKER_NAME(placed + 1), type: 'user' });
  }

  addAtPlayhead() {
    return this.addAt(this.ruler.getAbsolutePosX());
  }

  remove(id) {
    if (!this.items.get(id)) {
      return false;
    }

    return this.#change('Remove marker', () => {
      project.execute({ type: 'marker.remove', markerId: id });
    });
  }

  /**
   * The cuts scene detection found, as markers. They replace the scene markers of an
   * earlier detection; markers placed by hand stay, and a scene where one already is
   * is skipped.
   * @param {Array<{ time: number, type?: string }>} scenes
   * @returns {number} scene markers now on the timeline
   */
  setScenes(scenes) {
    this.#change('Detect scenes', () => {
      project.execute({ type: 'marker.setScenes', scenes });
    });

    return this.items.all().filter(marker => marker.getType() === 'scene').length;
  }

  /** Remove every marker, in one undo step */
  removeAll() {
    const ids = this.items.all().map(marker => marker.getId());

    this.#change('Clear markers', () => {
      ids.forEach(markerId => project.execute({ type: 'marker.remove', markerId }));
    });

    return ids.length;
  }

  edit(id, config) {
    if (!this.items.get(id)) {
      return false;
    }

    return this.#change('Edit marker', () => {
      if (config.time !== undefined) {
        project.execute({ type: 'marker.move', markerId: id, time: Math.max(0, config.time) });
      }

      if (config.label !== undefined) {
        project.execute({ type: 'marker.rename', markerId: id, label: config.label });
      }
    });
  }

  select(id) {
    const marker = this.items.select(id);

    if (!marker) {
      return null;
    }

    this.view.setState({ selectedId: id });
    this.#onSelect(marker.toJSON());

    const markerPosX = getPosXFromTime(marker.getTime());
    const viewportStart = this.ruler.getPosX();
    const viewportEnd = viewportStart + this.ruler.getRange().width;
    const isOutsideViewport = markerPosX < viewportStart || markerPosX > viewportEnd;

    if (isOutsideViewport) {
      this.#onMove({ time: marker.getTime(), posX: markerPosX });
    } else {
      this.#onScrubberMove({ time: marker.getTime(), posX: markerPosX });
    }

    return marker;
  }

  getSelected() {
    return this.items.getSelected();
  }

  goToPrevious(currentTime = 0) {
    const selected = this.items.getSelected();
    const allMarkers = this.items.all();

    if (allMarkers.length === 0) {
      return null;
    }

    if (selected) {
      const currentIndex = allMarkers.findIndex(marker => marker.getId() === selected.getId());

      if (currentIndex > 0) {
        const marker = allMarkers[currentIndex - 1];
        this.select(marker.getId());

        return marker;
      }

      return null;
    }

    for (let idx = allMarkers.length - 1; idx >= 0; idx--) {
      const marker = allMarkers[idx];

      if (marker.getTime() < currentTime) {
        this.select(marker.getId());

        return marker;
      }
    }

    const marker = allMarkers[allMarkers.length - 1];
    this.select(marker.getId());

    return marker;
  }

  goToNext(currentTime = 0) {
    const selected = this.items.getSelected();
    const allMarkers = this.items.all();

    if (allMarkers.length === 0) {
      return null;
    }

    if (selected) {
      const currentIndex = allMarkers.findIndex(marker => marker.getId() === selected.getId());

      if (currentIndex < allMarkers.length - 1) {
        const marker = allMarkers[currentIndex + 1];
        this.select(marker.getId());

        return marker;
      }

      return null;
    }

    for (const marker of allMarkers) {
      if (marker.getTime() > currentTime) {
        this.select(marker.getId());

        return marker;
      }
    }

    const marker = allMarkers[0];
    this.select(marker.getId());

    return marker;
  }

  zoom() {
    this.#render();

    return this.moveTo(this.ruler.getPosX());
  }

  moveTo(posX) {
    this.view.setState({ translateX: -posX });

    return true;
  }

  updateFrame(posX) {
    if (posX <= 0) {
      return false;
    }

    this.view.setState({ translateX: -posX });

    return true;
  }

  export() {
    return this.items.toJSON();
  }

  getMarkers() {
    return this.items.all();
  }

  count() {
    return this.items.count();
  }

  getLoopBounds() {
    const markers = this.items.all();

    if (markers.length < 2) {
      return null;
    }

    return {
      start: markers[0].getTime(),
      end: markers[1].getTime()
    };
  }

  destroy() {
    this.#unsubscribeProject?.();
    this.#unsubscribeProject = null;
    this.items.clear();
    this.view.destroy();

    this.#onMove = null;
    this.#onScrubberMove = null;
    this.#onChange = null;
    this.#onSelect = null;
  }

  #render() {
    const markers = this.items.map(marker => ({
      id: marker.getId(),
      time: marker.getTime(),
      label: marker.getLabel(),
      posX: getPosXFromTime(marker.getTime())
    }));

    this.view.setState({
      markers,
      selectedId: this.items.getSelected()?.getId() || null
    });
  }
}
