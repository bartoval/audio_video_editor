// @ts-check

/**
 * @typedef {{ size: number, read: (samples: Float32Array) => void }} SignalSource
 *   read fills `samples` with the latest stretch of the signal, -1 to 1 (engine tapMedia)
 *
 * @typedef {Object} Oscilloscope
 * @property {HTMLCanvasElement} el
 * @property {(source: SignalSource) => void} start - draw the source, every frame
 * @property {() => void} stop - stop drawing and clear
 * @property {() => void} destroy
 */

/**
 * The live shape of a signal: a line across the canvas, drawn every frame while it runs.
 * Style it through CSS: its `color` is the line's (--oscilloscope-color).
 * @param {{ className?: string }} [options]
 * @returns {Oscilloscope}
 */
export function createOscilloscope({ className = '' } = {}) {
  const el = document.createElement('canvas');
  el.className = ['oscilloscope', className].filter(Boolean).join(' ');
  el.setAttribute('aria-hidden', 'true');

  let frame = 0;
  /** @type {SignalSource | null} */
  let source = null;
  let samples = new Float32Array(0);
  let color = '';

  const clear = () => el.getContext('2d')?.clearRect(0, 0, el.width, el.height);

  const draw = () => {
    frame = requestAnimationFrame(draw);
    const context = el.getContext('2d');
    if (!source || !context) return;

    source.read(samples);
    const { width, height } = el;
    const middle = height / 2;
    const step = width / (samples.length - 1);

    context.clearRect(0, 0, width, height);
    context.lineWidth = Math.max(1, (window.devicePixelRatio || 1) * 1.25);
    context.strokeStyle = color;
    context.beginPath();
    samples.forEach((sample, index) => {
      const y = middle - sample * middle * 0.9;
      if (index === 0) context.moveTo(0, y);
      else context.lineTo(index * step, y);
    });
    context.stroke();
  };

  const stop = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    source = null;
    clear();
  };

  return {
    el,

    start(next) {
      cancelAnimationFrame(frame);
      source = next;
      samples = new Float32Array(next.size);
      // The canvas at its shown size, sharp on dense screens; the colour as CSS resolves it
      const ratio = window.devicePixelRatio || 1;
      el.width = Math.round(el.clientWidth * ratio) || el.width;
      el.height = Math.round(el.clientHeight * ratio) || el.height;
      color = getComputedStyle(el).color;
      draw();
    },

    stop,

    destroy() {
      stop();
      el.remove();
    }
  };
}
