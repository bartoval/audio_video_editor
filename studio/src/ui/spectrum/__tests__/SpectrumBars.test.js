import { describe, it, expect, vi, afterEach } from 'vitest';
import { createSpectrumBars } from '../SpectrumBars';

const fakeContext = () => ({ clearRect: vi.fn(), fillRect: vi.fn() });

describe('createSpectrumBars', () => {
  afterEach(() => vi.unstubAllGlobals());

  const setup = () => {
    const frames = [];
    vi.stubGlobal('requestAnimationFrame', callback => frames.push(callback));
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const context = fakeContext();
    const bars = createSpectrumBars({ className: 'row-bars' });
    bars.el.getContext = () => context;

    return { bars, context, frames };
  };

  it('draws at its fixed resolution, resting low once on the page', () => {
    const { bars, context, frames } = setup();

    expect([bars.el.className, bars.el.width, bars.el.height]).toEqual([
      'spectrum row-bars',
      144,
      48
    ]);
    frames.shift()();
    expect(context.fillRect).toHaveBeenCalledTimes(16);
    expect(context.fillRect.mock.calls.every(call => call[3] < 48 * 0.1)).toBe(true);
  });

  it('follows its source every frame while it runs, then rests', () => {
    const { bars, context, frames } = setup();
    const source = { bins: 128, read: vi.fn(levels => levels.fill(255)) };

    bars.start(source);
    expect(source.read).toHaveBeenCalledTimes(1);
    // Full level: full height
    expect(context.fillRect.mock.calls.at(-1)[3]).toBe(48);

    frames.at(-1)();
    expect(source.read).toHaveBeenCalledTimes(2);

    bars.stop();
    expect(context.fillRect.mock.calls.at(-1)[3]).toBeLessThan(48 * 0.1);
    frames.at(-1)();
    expect(source.read).toHaveBeenCalledTimes(2);
  });
});
