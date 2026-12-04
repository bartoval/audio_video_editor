/**
 * The benchmark's probe: the context time of the first sound that reaches it, then, every second
 * of audio, how far the audio clock got against the wall clock (a late or missed render quantum
 * makes the audio fall behind)
 */
class Probe extends AudioWorkletProcessor {
  heard = false;
  next = 0;

  process(inputs) {
    if (!this.heard && inputs.some(input => input.some(channel => channel.some(value => value)))) {
      this.heard = true;
      this.port.postMessage({ firstSound: currentTime });
    }

    if (currentFrame >= this.next) {
      this.next = currentFrame + sampleRate;
      this.port.postMessage({ frame: currentFrame, wall: Date.now() });
    }

    return true;
  }
}

registerProcessor('bench-probe', Probe);
