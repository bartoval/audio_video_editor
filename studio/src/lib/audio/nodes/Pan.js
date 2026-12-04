export default class Pan {
  constructor(config = {}) {
    this.node = null;
    this.maxValue = config.maxValue || 1;
    this.minValue = config.minValue || -1;
    this.value = config.panValue || 0;
  }

  /** Get panner node */
  getNode() {
    return this.node;
  }

  /** Get pan value */
  getValue() {
    return this.value;
  }

  /** Set pan value */
  setValue(value) {
    this.value =
      value >= this.maxValue ? this.maxValue : value < this.minValue ? this.minValue : value;
    this.node !== null && this.setNodeValue();

    return this.value;
  }

  /** Update the node's position: -1 left, 1 right */
  setNodeValue() {
    this.node.pan.value = this.value;
  }

  /**
   * Create panner node: equal-power stereo panning (StereoPannerNode, ADR 015)
   * @param {BaseAudioContext} context - the export renders offline, playback in the app's context
   */
  createNode(context) {
    this.node = context.createStereoPanner();
  }

  /** Remove panner node */
  removeNode() {
    this.node = null;
    return true;
  }

  /** Connect to destination */
  connectNode(destination) {
    this.node.connect(destination);
  }

  /** Disconnect from destination */
  disconnectNode(destination = '') {
    this.node !== null && this.node.disconnect(destination);
  }
}
