// @ts-check

import { audioContext, resume } from './context';

/**
 * @typedef {{ bins: number, read: (levels: Uint8Array) => void }} BandsTap
 *   read fills `levels` (length `bins`, low to high frequencies) with how loud each band is
 *   now, 0 to 255
 */

/** A media element is routed into a context only once: its tap is kept with it */
const taps = new WeakMap();

/** 128 bands: enough for a row's bars, smoothed over time as an analyser does */
const FFT_SIZE = 256;

/**
 * The bands of a media element that plays outside the mix (the library's player), to draw
 * them; reached through the engine's `tap()`. From the first call the element is heard through
 * the app's context.
 * @param {HTMLMediaElement} media
 * @returns {BandsTap}
 */
export function mediaBands(media) {
  if (!taps.has(media)) {
    const context = audioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = FFT_SIZE;
    context.createMediaElementSource(media).connect(analyser);
    analyser.connect(context.destination);
    taps.set(media, {
      bins: analyser.frequencyBinCount,
      read: levels => analyser.getByteFrequencyData(levels)
    });
  }

  // Through the context, the element is silent while the context waits for a gesture
  resume();

  return taps.get(media);
}
