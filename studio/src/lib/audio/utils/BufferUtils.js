/** Crop buffer to time range, on the nearest frames */
export const crop = (buffer, start, end) => {
  if (start <= -1 || end <= -1) {
    return buffer;
  }

  const { sampleRate, numberOfChannels, length } = buffer;
  const startSample = Math.round(start * sampleRate);
  const endSample = Math.min(Math.round(end * sampleRate), length);
  const newLength = endSample - startSample;

  const cropped = new AudioBuffer({ numberOfChannels, length: newLength, sampleRate });

  for (let i = 0; i < numberOfChannels; i++) {
    cropped.getChannelData(i).set(buffer.getChannelData(i).subarray(startSample, endSample));
  }

  return cropped;
};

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

export default { crop, extractChannels, createFromChannels };
