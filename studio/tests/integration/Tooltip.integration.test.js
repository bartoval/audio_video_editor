/**
 * Tooltips in a real browser: keyboard focus (:focus-visible) shows them at once, and a field
 * explained by its label explains itself when reached with Tab too.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { userEvent } from 'vitest/browser';
import { installTooltips } from '../../src/ui';
import '../../src/ui/floating/floating.css';
import '../../src/ui/tooltip/tooltip.css';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const shown = () => {
  const $tip = document.querySelector('.tooltip');
  return $tip?.matches(':popover-open') ? $tip.textContent : null;
};

describe('tooltips from the keyboard', () => {
  let uninstall;

  afterEach(() => {
    uninstall?.();
    document.body.replaceChildren();
  });

  it("shows a fader's explanation, which its label holds, when Tab reaches the fader", async () => {
    uninstall = installTooltips();
    const $fields = document.createElement('div');
    $fields.innerHTML = `
      <button>Before</button>
      <label for="threshold" data-tooltip="The level where the gate opens">Threshold</label>
      <input id="threshold" type="range">
    `;
    document.body.append($fields);
    $fields.querySelector('button').focus();

    await userEvent.keyboard('{Tab}');
    await wait(20);

    expect(document.activeElement.id).toBe('threshold');
    expect(shown()).toBe('The level where the gate opens');

    await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
    await wait(20);
    expect(shown()).toBe(null);
  });
});
