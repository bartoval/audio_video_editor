import { describe, it, expect, beforeEach } from 'vitest';
import { applyTransform3d, clamp } from '../animation.js';

describe('animation utilities', () => {
  describe('applyTransform3d', () => {
    let element;

    beforeEach(() => {
      element = document.createElement('div');
    });

    it('applies 3D transform to element', () => {
      applyTransform3d(element, 10, 20, 30);
      expect(element.style.transform).toBe('translate3d(10px, 20px, 30px)');
    });

    it('uses default values when not provided', () => {
      applyTransform3d(element);
      expect(element.style.transform).toBe('translate3d(0px, 0px, 0px)');
    });

    it('handles partial parameters', () => {
      applyTransform3d(element, 100);
      expect(element.style.transform).toBe('translate3d(100px, 0px, 0px)');

      applyTransform3d(element, 100, 200);
      expect(element.style.transform).toBe('translate3d(100px, 200px, 0px)');
    });

    it('handles null element gracefully', () => {
      expect(() => applyTransform3d(null, 10, 20, 30)).not.toThrow();
      expect(() => applyTransform3d(undefined, 10, 20, 30)).not.toThrow();
    });

    it('handles negative values', () => {
      applyTransform3d(element, -10, -20, -30);
      expect(element.style.transform).toBe('translate3d(-10px, -20px, -30px)');
    });
  });

  describe('clamp', () => {
    it('clamps value to min', () => {
      expect(clamp(5, 10, 20)).toBe(10);
      expect(clamp(-100, 0, 100)).toBe(0);
    });

    it('clamps value to max', () => {
      expect(clamp(25, 10, 20)).toBe(20);
      expect(clamp(200, 0, 100)).toBe(100);
    });

    it('returns value when within range', () => {
      expect(clamp(15, 10, 20)).toBe(15);
      expect(clamp(50, 0, 100)).toBe(50);
    });

    it('handles edge values', () => {
      expect(clamp(10, 10, 20)).toBe(10);
      expect(clamp(20, 10, 20)).toBe(20);
    });

    it('works with negative ranges', () => {
      expect(clamp(-5, -10, -1)).toBe(-5);
      expect(clamp(-15, -10, -1)).toBe(-10);
      expect(clamp(0, -10, -1)).toBe(-1);
    });
  });
});
