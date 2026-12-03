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

  setGain(currentTime, pausedAt) {
    let length = this._volumeData.length,
      lastVolumeValue = this.defaultValue,
      isPaddingZone = true;

    for (let i = 0; i < length; i++) {
      let curve = this._volumeData[i],
        curveData = curve.data,
        curveStartTime = currentTime + curve.startTime,
        curveDurationTime = curve.durationTime,
        curvePoints = curveData.values.filter((point, index) => {
          return curve.data.times[index] >= pausedAt;
        });
      curvePoints.length > 1 &&
        this.node.gain.setValueCurveAtTime(curvePoints, curveStartTime, curveDurationTime);
      if (
        isPaddingZone === true &&
        curve.startTime <= pausedAt &&
        curve.startTime + curveDurationTime >= pausedAt
      ) {
        isPaddingZone = false;
      }
      if (
        pausedAt > 0 &&
        isPaddingZone === true &&
        curve.startTime + curveDurationTime < pausedAt
      ) {
        lastVolumeValue = curveData.values[curveData.values.length - 1];
      }
    }

    if (isPaddingZone === true) {
      this.node.gain.value = lastVolumeValue;
    }
    return true;
  }

  /**
   * Set volume envelope data
   *
   * @param {VolumeEnvelope} sampleArrayInput - Volume curve samples
   * @param {number} [currentTime=0] - Current audio context time
   * @param {number} [pausedAt=0] - Time where playback was paused
   * @returns {boolean}
   */
  setVolumeData(sampleArrayInput, currentTime = 0, pausedAt = 0) {
    let length = sampleArrayInput.length,
      sampleArrayOutput = [];

    for (let i = 0; i < length; i++) {
      let sample = sampleArrayInput[i];
      sampleArrayOutput.push({
        startTime: sample.startTime,
        durationTime: sample.durationTime,
        data: sample.data
      });
    }

    this._volumeData = sampleArrayOutput;

    if (this.node !== null) {
      this.node.gain.cancelScheduledValues(0);
      this.setGain(currentTime, pausedAt);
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

  /** @param {BaseAudioContext} [context] - the export renders offline, playback in the app's context */
  createNode(context = window.audioContextInstance) {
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
