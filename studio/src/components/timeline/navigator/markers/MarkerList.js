import Marker from './Marker';

/**
 * MarkerList - the markers of the project sorted by time, and the selected one
 */
export default class MarkerList {
  constructor() {
    this.items = [];
    this.selected = null;
  }

  add(markerOrConfig) {
    const marker = markerOrConfig instanceof Marker ? markerOrConfig : new Marker(markerOrConfig);

    this.items.push(marker);
    this.#sortByTime();

    return marker;
  }

  get(id) {
    return this.items.find(marker => marker.getId() === id) || null;
  }

  getAtTime(time, threshold = 0.1) {
    return this.items.find(marker => Math.abs(marker.getTime() - time) <= threshold) || null;
  }

  all() {
    return this.items;
  }

  count() {
    return this.items.length;
  }

  clear() {
    this.items = [];
    this.selected = null;
  }

  select(markerOrId) {
    if (markerOrId instanceof Marker) {
      this.selected = markerOrId;
    } else {
      this.selected = this.get(markerOrId);
    }

    return this.selected;
  }

  getSelected() {
    return this.selected;
  }

  map(callback) {
    return this.items.map(callback);
  }

  toJSON() {
    return this.items.map(marker => marker.toJSON());
  }

  fromJSON(data) {
    this.clear();

    if (Array.isArray(data)) {
      for (const item of data) {
        this.add(Marker.fromJSON(item));
      }
    }

    return this;
  }

  #sortByTime() {
    this.items.sort((markerA, markerB) => markerA.getTime() - markerB.getTime());
  }
}
