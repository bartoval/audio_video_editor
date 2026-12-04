/**
 * Records what reaches it (the engine's master), in blocks, with the context frame of each
 * block's first sample, until told to stop. Read through the engine's `tap('master', 'capture')`.
 */
class Capture extends AudioWorkletProcessor {
  recording = false;

  constructor() {
    super();
    this.port.onmessage = ({ data }) => {
      this.recording = data === 'start';
      if (data === 'stop') this.port.postMessage({ done: true });
    };
  }

  process(inputs) {
    if (this.recording) {
      // No channels: nothing connected plays now, a block of silence
      const channels = inputs[0].map(channel => channel.slice());
      this.port.postMessage(
        { frame: currentFrame, channels },
        channels.map(channel => channel.buffer)
      );
    }
    return true;
  }
}

registerProcessor('engine-capture', Capture);
