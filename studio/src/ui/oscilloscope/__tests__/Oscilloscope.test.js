import { describe, it, expect, vi, afterEach } from 'vitest';
import { createOscilloscope } from '../Oscilloscope';

describe('createOscilloscope', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads its source every frame while it runs, and stops reading when stopped', () => {
    const frames = [];
    vi.stubGlobal('requestAnimationFrame', callback => frames.push(callback));
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const context = {
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn()
    };
    const oscilloscope = createOscilloscope({ className: 'row-scope' });
    oscilloscope.el.getContext = () => context;
    const source = { size: 4, read: vi.fn(samples => samples.set([0, 1, 0, -1])) };

    expect(oscilloscope.el.className).toBe('oscilloscope row-scope');
    oscilloscope.start(source);
    expect(source.read).toHaveBeenCalledTimes(1);
    expect(context.lineTo).toHaveBeenCalledTimes(3);

    frames.at(-1)();
    expect(source.read).toHaveBeenCalledTimes(2);

    oscilloscope.stop();
    frames.at(-1)();
    expect(source.read).toHaveBeenCalledTimes(2);
    expect(context.clearRect).toHaveBeenCalled();
  });
});
