import { vi } from 'vitest';

// Mock requestAnimationFrame
global.requestAnimationFrame = vi.fn(callback => {
  return setTimeout(callback, 16);
});

global.cancelAnimationFrame = vi.fn(id => {
  clearTimeout(id);
});

// Mock ResizeObserver
global.ResizeObserver = vi.fn().mockImplementation(function () {
  this.observe = vi.fn();
  this.unobserve = vi.fn();
  this.disconnect = vi.fn();
});

// Mock IntersectionObserver
global.IntersectionObserver = vi.fn().mockImplementation(function () {
  this.observe = vi.fn();
  this.unobserve = vi.fn();
  this.disconnect = vi.fn();
});

// Mock Image for thumbnail loading
global.Image = class {
  constructor() {
    setTimeout(() => {
      if (this.onload) {
        this.onload();
      }
    }, 0);
  }
};

// Mock fetch for manifest/thumbnails
global.fetch = vi.fn(() =>
  Promise.resolve({
    ok: true,
    json: () =>
      Promise.resolve({
        scales: {
          0.01: { scale: '0.01', interval: 1, totalThumbs: 10, tiles: ['tile-0.png'] },
          0.02: { scale: '0.02', interval: 2, totalThumbs: 10, tiles: ['tile-0.png'] },
          0.05: { scale: '0.05', interval: 5, totalThumbs: 10, tiles: ['tile-0.png'] },
          0.1: { scale: '0.1', interval: 10, totalThumbs: 10, tiles: ['tile-0.png'] },
          0.2: { scale: '0.2', interval: 20, totalThumbs: 10, tiles: ['tile-0.png'] }
        }
      }),
    arrayBuffer: () => Promise.resolve(new ArrayBuffer(0))
  })
);

// Mock SVG methods
if (typeof SVGElement !== 'undefined') {
  SVGElement.prototype.getBBox = vi.fn(() => ({
    x: 0,
    y: 0,
    width: 100,
    height: 20
  }));
}

// Mock Canvas 2D context
HTMLCanvasElement.prototype.getContext = vi.fn(type => {
  if (type === '2d') {
    return {
      fillStyle: '',
      strokeStyle: '',
      font: '',
      textAlign: '',
      textBaseline: '',
      fillRect: vi.fn(),
      clearRect: vi.fn(),
      fillText: vi.fn(),
      strokeText: vi.fn(),
      measureText: vi.fn(text => ({ width: text.length * 8 })),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      closePath: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      scale: vi.fn()
    };
  }
  return null;
});

// happy-dom has no Popover API: enough of it for ui/popover. showPopover and hidePopover fire
// beforetoggle and toggle; a button's click() toggles its popoverTargetElement unless the click
// was cancelled. Light dismiss (Esc, a click outside) is left to the browser tests.
if (!HTMLElement.prototype.showPopover) {
  const open = new WeakSet();
  const toggle = (/** @type {HTMLElement} */ el, /** @type {'open' | 'closed'} */ newState) => {
    if (open.has(el) === (newState === 'open')) return;
    el.dispatchEvent(Object.assign(new Event('beforetoggle'), { newState }));
    if (newState === 'open') open.add(el);
    else open.delete(el);
    el.dispatchEvent(Object.assign(new Event('toggle'), { newState }));
  };

  HTMLElement.prototype.showPopover = function () {
    toggle(this, 'open');
  };
  HTMLElement.prototype.hidePopover = function () {
    toggle(this, 'closed');
  };

  let lastClick = null;
  window.addEventListener('click', event => (lastClick = event), true);
  const click = HTMLElement.prototype.click;
  HTMLElement.prototype.click = function () {
    click.call(this);
    const target = this.popoverTargetElement;
    if (target && !lastClick?.defaultPrevented)
      toggle(target, open.has(target) ? 'closed' : 'open');
  };
}
