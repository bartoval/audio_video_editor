import { describe, it, expect, afterEach } from 'vitest';
import { bindDisclosure, disclosureChevron } from '../Disclosure';

describe('bindDisclosure', () => {
  let binding;

  const make = options => {
    document.body.innerHTML = `
      <button type="button" class="disclosure" aria-controls="part">${disclosureChevron()}Open</button>
      <div id="part"></div>
    `;
    const $toggle = document.querySelector('button');
    const $part = document.querySelector('#part');
    binding = bindDisclosure($toggle, $part, options);

    return { $toggle, $part };
  };

  afterEach(() => {
    binding?.destroy();
    document.body.innerHTML = '';
  });

  it('starts closed, then opens and closes its part from the button', () => {
    const { $toggle, $part } = make();
    expect($toggle.getAttribute('aria-expanded')).toBe('false');
    expect($part.hidden).toBe(true);

    $toggle.click();
    expect($toggle.getAttribute('aria-expanded')).toBe('true');
    expect($part.hidden).toBe(false);

    $toggle.click();
    expect($part.hidden).toBe(true);
  });

  it('can start open', () => {
    const { $toggle, $part } = make({ open: true });
    expect($toggle.getAttribute('aria-expanded')).toBe('true');
    expect($part.hidden).toBe(false);
  });

  it('draws a chevron inside its button', () => {
    const { $toggle } = make();
    expect($toggle.querySelector('.disclosure__chevron .icon')).not.toBeNull();
  });

  it('stops answering once destroyed', () => {
    const { $toggle, $part } = make();
    binding.destroy();
    $toggle.click();
    expect($part.hidden).toBe(true);
  });
});
