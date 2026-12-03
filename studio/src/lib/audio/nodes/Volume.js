// @ts-check

/**
 * @typedef {import('@types').VolumeConfig} VolumeConfig
 * @typedef {import('@types').VolumeEnvelope} VolumeEnvelope
 */

/**
 * Volume node - the envelope (gain over time: the clip's fades), then the clip's own gain
 * (volume slider, mute). Two GainNodes in a row: the envelope automation would overwrite a gain set on the same
 * node, and the nodes are rebuilt on every play, so the clip gain is applied when created.
 */
export default class Volume {
  /** @type {GainNode | null} envelope: the input, what sources connect to */
  node = null;
  /** @type {GainNode | null} clip gain, after the envelope */
  master = null;
  /** @type {number} Default gain value */
  defaultValue = 1.0;
  /** @type {VolumeEnvelope} Volume envelope curves */
  _volumeData = [];
  /** @type {number} Master gain multiplier (0-2) */
  _masterGain = 1;

  /**
   * @param {VolumeConfig} [config={}]
   */
  constructor(config = {}) {
    this._volumeData = config.volumeData || [];
    this._masterGain = config.gain ?? 1;
  }

  getNode() {
    return this.node;
  }

  /**
   * Schedule the envelope. The clip's time 0 plays at context time `clipZero`; playback starts
   * `from` seconds into the clip (0 or less: at its start). A curve under way there goes on from
   * the value it has: along the same line to its next point, then the rest of it.
   * @param {number} clipZero - context seconds
   * @param {number} [from] - seconds into the clip
   */
  setGain(clipZero, from = 0) {
    const param = this.node.gain;
    const at = Math.max(0, from);

    param.setValueAtTime(this.#valueAt(at), clipZero + at);

    for (const { startTime, durationTime, data } of this._volumeData) {
      const end = startTime + durationTime;
      const { values } = data;

      if (end <= at) {
        continue;
      }

      if (startTime >= at) {
        param.setValueCurveAtTime(values, clipZero + startTime, durationTime);
        continue;
      }

      const step = durationTime / (values.length - 1);
      const next = Math.floor((at - startTime) / step) + 1;
      const nextTime = startTime + next * step;
      param.linearRampToValueAtTime(values[next], clipZero + nextTime);

      if (next < values.length - 1) {
        param.setValueCurveAtTime(values.slice(next), clipZero + nextTime, end - nextTime);
      }
    }

    return true;
  }

  /**
   * The envelope's gain at a time of the clip: 1 before any curve, a curve's line inside it,
   * its last value after it
   * @param {number} time - seconds into the clip
   */
  #valueAt(time) {
    let gain = this.defaultValue;

    for (const { startTime, durationTime, data } of this._volumeData) {
      const { values } = data;

      if (time < startTime) {
        break;
      }

      if (time >= startTime + durationTime) {
        gain = values[values.length - 1];
        continue;
      }

      const position = ((time - startTime) / durationTime) * (values.length - 1);
      const index = Math.floor(position);

      return values[index] + (values[index + 1] - values[index]) * (position - index);
    }

    return gain;
  }

  /**
   * Set volume envelope data; scheduled again at once if the node plays
   *
   * @param {VolumeEnvelope} sampleArrayInput - Volume curve samples
   * @param {number} [clipZero=0] - context time at which the clip's time 0 plays
   * @param {number} [from=0] - seconds into the clip to schedule from
   * @returns {boolean}
   */
  setVolumeData(sampleArrayInput, clipZero = 0, from = 0) {
    this._volumeData = sampleArrayInput.map(({ startTime, durationTime, data }) => ({
      startTime,
      durationTime,
      data
    }));

    if (this.node !== null) {
      this.node.gain.cancelScheduledValues(0);
      this.setGain(clipZero, from);
    }

    return true;
  }

  getVolumeData() {
    return this._volumeData;
  }

  /** @param {number} value - 0-2, where 1 is unity; 0 mutes */
  setMasterGain(value) {
    this._masterGain = value;

    if (this.master) {
      this.master.gain.value = value;
    }
  }

  getMasterGain() {
    return this._masterGain;
  }

  /** @param {BaseAudioContext} context - the export renders offline, playback in the app's context */
  createNode(context) {
    this.node = context.createGain();
    this.master = context.createGain();
    this.master.gain.value = this._masterGain;
    this.node.connect(this.master);

    return true;
  }

  removeNode() {
    this.node?.disconnect();
    this.master?.disconnect();
    this.node = null;
    this.master = null;

    return true;
  }

  connectNode(destination) {
    this.master.connect(destination);

    return true;
  }

  disconnectNode(destination) {
    this.master.disconnect(destination);

    return true;
  }
}
