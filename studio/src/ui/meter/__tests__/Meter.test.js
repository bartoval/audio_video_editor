import { describe, it, expect } from 'vitest';
import { createMeter } from '../Meter';

describe('createMeter', () => {
  it('shows a share of its groove, kept between empty and full', () => {
    const meter = createMeter({ label: 'Level' });

    meter.set(0.4, '-24 LUFS');
    expect(meter.el.style.getPropertyValue('--meter-value')).toBe('0.4');
    expect(meter.el.getAttribute('aria-valuetext')).toBe('-24 LUFS');

    meter.set(3);
    expect(meter.el.style.getPropertyValue('--meter-value')).toBe('1');
    expect(meter.el.hasAttribute('aria-valuetext')).toBe(false);
  });

  it('is empty and idle with nothing to show', () => {
    const meter = createMeter({ label: 'Reduction', fromEnd: true });

    meter.set(null);
    expect(meter.el.classList.contains('is-idle')).toBe(true);
    expect(meter.el.classList.contains('meter--from-end')).toBe(true);
    expect(meter.el.style.getPropertyValue('--meter-value')).toBe('0');
  });
});
