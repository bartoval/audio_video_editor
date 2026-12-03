/**
 * Waveform drawn on a real canvas: colors, highlight and device pixels
 */
import { describe, it, expect, afterEach } from 'vitest';
import '../../src/ui/waveform/waveform.css';
import { createWaveform } from '../../src/ui/waveform/Waveform';

const BASE = [0, 0, 255];
const HIGHLIGHT = [255, 0, 0];

/** Full scale: every column spans the whole height (max 1, min -1) */
const fullScale = {
  duration: 10,
  read: ({ columns }) => Float32Array.from({ length: columns * 2 }, (_, i) => (i % 2 ? -1 : 1))
};

/** Color of the pixel at CSS position (x, y) of the first tile */
const pixelAt = ($el, x, y) => {
  const $tile = $el.querySelector('canvas');
  const ratio = $tile.width / $tile.getBoundingClientRect().width;
  const { data } = $tile
    .getContext('2d')
    .getImageData(Math.floor(x * ratio), Math.floor(y * ratio), 1, 1);

  return [data[0], data[1], data[2]];
};

describe('Waveform (browser)', () => {
  let waveform;
  let $box;

  const mount = async () => {
    $box = document.createElement('div');
    $box.style.cssText = 'width: 200px; height: 40px';
    document.body.append($box);
    waveform = createWaveform({ source: fullScale });
    waveform.el.style.setProperty('--waveform-color', `rgb(${BASE})`);
    waveform.el.style.setProperty('--waveform-highlight-color', `rgb(${HIGHLIGHT})`);
    waveform.el.style.setProperty('--waveform-line-width', '2px');
    $box.append(waveform.el);
    await waveform.redraw();
  };

  afterEach(() => {
    waveform?.destroy();
    $box?.remove();
  });

  it('fills the element with the base color', async () => {
    await mount();

    expect(pixelAt(waveform.el, 50, 20)).toEqual(BASE);
    expect(pixelAt(waveform.el, 150, 5)).toEqual(BASE);
  });

  it('draws the highlighted range in the highlight color', async () => {
    await mount();
    waveform.setHighlight(0, 5);
    await waveform.redraw();

    expect(pixelAt(waveform.el, 50, 20)).toEqual(HIGHLIGHT);
    expect(pixelAt(waveform.el, 150, 20)).toEqual(BASE);
  });

  it('sizes the canvas in device pixels', async () => {
    await mount();
    const $tile = waveform.el.querySelector('canvas');

    expect($tile.width).toBe(Math.round(200 * window.devicePixelRatio));
    expect($tile.getBoundingClientRect().height).toBe(40);
  });

  it('draws only the canvases near the viewport', async () => {
    $box = document.createElement('div');
    $box.style.cssText = 'width: 300px; height: 40px; overflow-x: auto';
    const $wide = document.createElement('div');
    $wide.style.cssText = 'width: 40000px; height: 40px';
    $box.append($wide);
    document.body.append($box);
    waveform = createWaveform({ source: fullScale });
    $wide.append(waveform.el);
    await waveform.redraw();
    await new Promise(resolve => setTimeout(resolve, 100));

    const drawn = () =>
      [...waveform.el.querySelectorAll('canvas')].map($tile => ($tile.width > 0 ? 1 : 0));
    expect(drawn()).toEqual([1, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

    $box.scrollLeft = 20000;
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(drawn()).toEqual([0, 0, 0, 0, 1, 0, 0, 0, 0, 0]);
  });

  it('redraws at the new width after a resize', async () => {
    await mount();
    $box.style.width = '300px';
    await new Promise(resolve => setTimeout(resolve, 100));

    expect(waveform.el.querySelector('canvas').getBoundingClientRect().width).toBe(300);
  });
});
