import { describe, it, expect, vi, beforeEach } from 'vitest';
import { signal } from '../../../../../lib/signal';
import { createEffectSlot } from '../createEffectSlot';

describe('createEffectSlot', () => {
  let state;
  let onBypass;
  let slot;
  const $ = ref => slot.el.querySelector(`[data-ref="${ref}"]`);

  beforeEach(() => {
    document.body.innerHTML = '';
    state = {
      enabled: signal(true),
      on: signal(true),
      changed: signal(false),
      summary: signal('2 bands')
    };
    onBypass = vi.fn();
    slot = createEffectSlot(document.body, {
      id: 'eq',
      title: 'EQ',
      onLabel: 'EQ on',
      lampColor: 'var(--fn-eq)',
      className: 'eq',
      ...state,
      onBypass
    });
  });

  it('heads its body with the name, the summary and a lamp in the effect colour', () => {
    expect(slot.el.className).toBe('effect-slot eq');
    expect(slot.el.getAttribute('aria-label')).toBe('EQ');
    expect($('summary').textContent).toBe('2 bands');
    expect($('on').nextElementSibling).toBe($('toggle'));
    expect($('toggle').lastElementChild.classList.contains('disclosure__chevron')).toBe(true);
    expect($('on').checked).toBe(true);
    expect($('on').style.getPropertyValue('--lamp-color')).toBe('var(--fn-eq)');
    expect(slot.body).toBe($('body'));
    expect(slot.body.parentElement).toBe(slot.el);
  });

  it('closes and opens its body with the reveal motion, open at first', () => {
    expect($('toggle').classList.contains('disclosure')).toBe(true);
    expect($('toggle').querySelector('.disclosure__chevron')).not.toBeNull();
    expect($('body').classList.contains('reveal')).toBe(true);
    expect($('body').hidden).toBe(false);
    expect($('toggle').getAttribute('aria-expanded')).toBe('true');

    $('toggle').click();
    expect($('body').hidden).toBe(true);
    expect($('toggle').getAttribute('aria-expanded')).toBe('false');

    $('toggle').click();
    expect($('body').hidden).toBe(false);
  });

  it('follows its state: off, changed, and disabled without a clip', () => {
    state.on.set(false);
    expect(slot.el.classList.contains('is-off')).toBe(true);
    expect($('on').checked).toBe(false);

    state.changed.set(true);
    expect($('changed').hidden).toBe(false);

    state.enabled.set(false);
    expect(slot.el.classList.contains('is-disabled')).toBe(true);
    expect($('on').disabled).toBe(true);
    expect($('summary').textContent).toBe('');
  });

  it('reports the switch, and goes away on destroy', () => {
    $('on').click();
    expect(onBypass).toHaveBeenCalledTimes(1);

    slot.destroy();
    expect(document.querySelector('.effect-slot')).toBeNull();
  });
});
