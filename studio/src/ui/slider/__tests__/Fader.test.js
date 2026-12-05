import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createFader } from '../Fader';

/** The bar is 200px wide: with a range of -100 to 100, a pixel is one unit */
const WIDTH = 200;

describe('createFader', () => {
  let $input;
  let $value;
  let fader;
  const property = name => fader.el.style.getPropertyValue(name);
  const pointer = (type, clientX, init = {}) =>
    $input.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        button: 0,
        clientX,
        ...init
      })
    );

  beforeEach(() => {
    $input = document.createElement('input');
    $input.type = 'range';
    $input.className = 'slider';
    $input.min = '-100';
    $input.max = '100';
    $input.value = '0';
    $value = document.createElement('span');
    $value.textContent = '0';
    document.body.append($input, $value);
  });

  afterEach(() => {
    fader?.destroy();
    document.body.innerHTML = '';
  });

  /** A fader whose bar has a width, as laid out */
  const make = options => {
    fader = createFader($input, options);
    Object.defineProperty(fader.el, 'clientWidth', { value: WIDTH });

    return fader;
  };

  it('wraps the input in a bar, filled from the neutral value', () => {
    make({ origin: 0 });

    expect($input.parentElement).toBe(fader.el);
    expect(fader.el.classList.contains('fader')).toBe(true);
    expect($input.classList.contains('fader__input')).toBe(true);
    // 0 of -100 to 100: the centre, nothing filled
    expect(property('--fader-origin')).toBe('0.5');
    expect(property('--fader-value')).toBe('0.5');
    expect(property('--fader-span')).toBe('0');
    expect(fader.el.classList.contains('is-at-origin')).toBe(true);
  });

  it('fills from the minimum without an origin', () => {
    make();

    expect(property('--fader-origin')).toBe('0');
    expect(property('--fader-span')).toBe('0.5');
  });

  it('follows the value from input events, and when set in code once synced', () => {
    make({ origin: 0 });

    $input.value = '50';
    $input.dispatchEvent(new Event('input'));
    expect(property('--fader-value')).toBe('0.75');
    expect(property('--fader-span')).toBe('0.25');

    $input.value = '-100';
    expect(property('--fader-value')).toBe('0.75');
    fader.sync();
    expect(property('--fader-value')).toBe('0');
  });

  it('moves by how far the pointer travels, wherever the bar is grabbed', () => {
    make({ origin: 0 });
    const onInput = vi.fn();
    const onChange = vi.fn();
    $input.addEventListener('input', onInput);
    $input.addEventListener('change', onChange);

    // Grabbed near the left end: a native range would jump to -90; this one stays at 0
    pointer('pointerdown', 10);
    expect($input.value).toBe('0');
    expect(fader.el.classList.contains('is-dragging')).toBe(true);

    pointer('pointermove', 60);
    expect($input.value).toBe('50');
    expect(onInput).toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();

    pointer('pointerup', 60);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(fader.el.classList.contains('is-dragging')).toBe(false);
  });

  it('stands up when vertical: dragging up raises the value', () => {
    fader = createFader($input, { origin: 0, vertical: true });
    Object.defineProperty(fader.el, 'clientHeight', { value: WIDTH });
    const at = (type, clientY) => pointer(type, 0, { clientY });

    expect(fader.el.classList.contains('fader--vertical')).toBe(true);
    at('pointerdown', 150);
    at('pointermove', 100);
    expect($input.value).toBe('50');

    at('pointermove', 180);
    expect($input.value).toBe('-30');
    at('pointerup', 180);
  });

  it('marks a standing fader and meters a level beside it, on its own axis', () => {
    fader = createFader($input, {
      vertical: true,
      scale: [
        { at: 0, label: '0' },
        { at: -50, label: '−50' }
      ],
      channels: 2
    });
    const marks = [...fader.el.querySelectorAll('.fader__mark')];
    const levels = [...fader.el.querySelectorAll('.fader__level')];

    // Where the edge would be at that value: a share of the bar from its foot
    expect(marks.map($mark => [$mark.textContent, $mark.style.getPropertyValue('--mark')])).toEqual(
      [
        ['0', '0.5'],
        ['−50', '0.25']
      ]
    );
    expect(levels).toHaveLength(2);

    fader.level([50, null]);
    expect(levels.map($level => $level.style.getPropertyValue('--level'))).toEqual(['0.75', '0']);
    expect(levels.map($level => $level.classList.contains('is-idle'))).toEqual([false, true]);
  });

  it('lies down without marks or a meter', () => {
    fader = createFader($input, { scale: [{ at: 0, label: '0' }], channels: 2 });

    expect(fader.el.querySelector('.fader__scale, .fader__meter')).toBeNull();
  });

  it('a press without a move changes nothing', () => {
    make({ origin: 0 });
    const onChange = vi.fn();
    $input.addEventListener('change', onChange);

    pointer('pointerdown', 150);
    pointer('pointerup', 150);

    expect($input.value).toBe('0');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('moves a tenth as far with Shift held', () => {
    $input.value = '20';
    make({ origin: 0 });

    pointer('pointerdown', 100, { shiftKey: true });
    pointer('pointermove', 200, { shiftKey: true });

    expect($input.value).toBe('30');
  });

  it('rests on the origin near it, and clicks as it gets there', () => {
    $input.value = '40';
    make({ origin: 0 });

    pointer('pointerdown', 100);
    // 3 is within 2% of the range from the origin
    pointer('pointermove', 63);

    expect($input.value).toBe('0');
    expect(fader.el.querySelector('.fader__edge').classList.contains('is-detent')).toBe(true);
  });

  it('returns to the origin on a double-click', () => {
    $input.value = '70';
    make({ origin: 0 });
    const onChange = vi.fn();
    $input.addEventListener('change', onChange);

    $input.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));

    expect($input.value).toBe('0');
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('takes a typed value from the shown one', () => {
    make({ origin: 0, $value });
    const onChange = vi.fn();
    $input.addEventListener('change', onChange);

    $value.click();
    const $entry = fader.el.ownerDocument.querySelector('.fader__entry');
    expect($entry).not.toBeNull();
    $entry.value = '-35,5';
    $entry.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));

    expect($input.value).toBe('-35');
    expect(onChange).toHaveBeenCalledTimes(1);
    expect($value.isConnected).toBe(true);
  });

  it('keeps the value when typing is escaped, and reads with the given parser', () => {
    make({ origin: 0, $value, parse: text => (text === 'L' ? -100 : Number(text)) });

    $value.click();
    let $entry = document.querySelector('.fader__entry');
    $entry.value = '80';
    $entry.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect($input.value).toBe('0');

    $value.click();
    $entry = document.querySelector('.fader__entry');
    $entry.value = 'L';
    $entry.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect($input.value).toBe('-100');
  });

  it('ignores the pointer and typing while disabled', () => {
    make({ origin: 0, $value });
    $input.disabled = true;

    pointer('pointerdown', 100);
    pointer('pointermove', 180);
    $value.click();

    expect($input.value).toBe('0');
    expect(document.querySelector('.fader__entry')).toBeNull();
  });

  it('is drawn bypassed while what it sets is not heard, and can still be set', () => {
    make({ origin: 0 });
    fader.setBypassed(true);
    expect(fader.el.classList.contains('is-bypassed')).toBe(true);

    pointer('pointerdown', 100);
    pointer('pointermove', 150);
    pointer('pointerup', 150);
    expect($input.value).toBe('50');

    fader.setBypassed(false);
    expect(fader.el.classList.contains('is-bypassed')).toBe(false);
  });

  it('stops following once destroyed', () => {
    make();
    fader.destroy();

    $input.value = '100';
    $input.dispatchEvent(new Event('input'));
    pointer('pointerdown', 0);
    pointer('pointermove', 100);

    expect(property('--fader-value')).toBe('0.5');
  });
});
