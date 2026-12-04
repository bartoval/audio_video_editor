import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createFader } from '../Fader';

describe('createFader', () => {
  let $input;
  let fader;
  const property = name => $input.style.getPropertyValue(name);

  beforeEach(() => {
    $input = document.createElement('input');
    $input.type = 'range';
    $input.className = 'slider';
    $input.min = '-100';
    $input.max = '100';
    $input.value = '0';
    document.body.append($input);
  });

  afterEach(() => {
    fader?.destroy();
    $input.remove();
  });

  it('draws the slider as a fader, its scale and where the fill starts', () => {
    fader = createFader($input, { origin: 0, ticks: 8 });

    expect($input.classList.contains('slider--fader')).toBe(true);
    expect(property('--slider-ticks')).toBe('8');
    // 0 of -100 to 100: the centre
    expect(property('--slider-origin')).toBe('0.5');
    expect(property('--slider-value')).toBe('0.5');
  });

  it('fills from the minimum without an origin', () => {
    fader = createFader($input);

    expect(property('--slider-origin')).toBe('0');
    expect(property('--slider-ticks')).toBe('10');
  });

  it('follows the value as the user drags, and when set in code once synced', () => {
    fader = createFader($input, { origin: 0 });

    $input.value = '50';
    $input.dispatchEvent(new Event('input'));
    expect(property('--slider-value')).toBe('0.75');

    $input.value = '-100';
    expect(property('--slider-value')).toBe('0.75');
    fader.sync();
    expect(property('--slider-value')).toBe('0');
  });

  it('stops following once destroyed', () => {
    fader = createFader($input);
    fader.destroy();

    $input.value = '100';
    $input.dispatchEvent(new Event('input'));
    expect(property('--slider-value')).toBe('0.5');
  });
});
