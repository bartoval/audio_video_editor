import { describe, it, expect } from 'vitest';
import { clipHue, TRACK_HUE_COUNT } from '../clipHue';

describe('clipHue', () => {
  it('gives each row a hue, in turn', () => {
    expect(clipHue(0)).toBe('var(--track-hue-1)');
    expect(clipHue(TRACK_HUE_COUNT - 1)).toBe(`var(--track-hue-${TRACK_HUE_COUNT})`);
    expect(clipHue(TRACK_HUE_COUNT)).toBe('var(--track-hue-1)');
  });

  it('takes the first hue for a row it cannot place', () => {
    expect(clipHue(-1)).toBe('var(--track-hue-1)');
  });
});
