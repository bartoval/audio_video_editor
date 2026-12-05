import { describe, it, expect } from 'vitest';
import { createTimer } from '../createTimer';

describe('createTimer', () => {
  const ratio = timer => timer.el.querySelector('[data-ref="ratio"]');

  it('is a timer, not read aloud at every change while it runs', () => {
    const timer = createTimer(document.createElement('div'));
    expect(timer.el.getAttribute('role')).toBe('timer');
    expect(timer.el.hasAttribute('aria-live')).toBe(false);
  });

  it('shows the aspect ratio badge only while there is a video', () => {
    const timer = createTimer(document.createElement('div'));
    expect(ratio(timer).hidden).toBe(true);

    timer.setState({ aspectRatio: '1920:1080' });
    expect(ratio(timer).hidden).toBe(false);
    expect(ratio(timer).textContent).toBe('16:9');

    timer.setState({ aspectRatio: '' });
    expect(ratio(timer).hidden).toBe(true);
  });
});
