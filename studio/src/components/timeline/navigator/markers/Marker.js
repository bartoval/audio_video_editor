import { newId } from '../../../../project/model';

/**
 * Marker model - represents a point in time on the timeline
 */
export default class Marker {
  constructor(config = {}) {
    const { id = newId(), time = 0, label = '', type = 'user' } = config;

    this.id = id;
    this.time = Math.max(0, time);
    this.label = label;
    this.type = type;
  }

  getId() {
    return this.id;
  }

  getTime() {
    return this.time;
  }

  getLabel() {
    return this.label;
  }

  getType() {
    return this.type;
  }

  toJSON() {
    return {
      id: this.id,
      time: this.time,
      label: this.label,
      type: this.type
    };
  }

  static fromJSON(data) {
    return new Marker(data);
  }
}
