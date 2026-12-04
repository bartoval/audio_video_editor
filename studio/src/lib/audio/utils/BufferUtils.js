/** Extract channel data from AudioBuffer */
export const extractChannels = buffer => {
  const { numberOfChannels } = buffer;
  const channels = [];

  for (let i = 0; i < numberOfChannels; i++) {
    channels.push(new Float32Array(buffer.getChannelData(i)));
  }

  return channels;
};

/** Create AudioBuffer from channel data */
export const createFromChannels = (channels, length, sampleRate) => {
  const buffer = new AudioBuffer({ numberOfChannels: channels.length, length, sampleRate });

  channels.forEach((data, i) => buffer.getChannelData(i).set(data));

  return buffer;
};

export default { extractChannels, createFromChannels };
