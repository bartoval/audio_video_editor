import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  escapeHtml,
  createElement,
  createFileInput,
  show,
  hide,
  createIconButton,
  togglePair,
  createVisibilityMixin
} from '../dom.js';

describe('DOM utilities', () => {
  let element;

  beforeEach(() => {
    element = document.createElement('div');
    document.body.appendChild(element);
  });

  afterEach(() => {
    element?.remove();
  });

  // ============================================================================
  // HTML escaping
  // ============================================================================

  describe('escapeHtml', () => {
    it('escapes ampersand', () => {
      expect(escapeHtml('foo & bar')).toBe('foo &amp; bar');
    });

    it('escapes less than', () => {
      expect(escapeHtml('<script>')).toBe('&lt;script&gt;');
    });

    it('escapes greater than', () => {
      expect(escapeHtml('a > b')).toBe('a &gt; b');
    });

    it('escapes double quotes', () => {
      expect(escapeHtml('say "hello"')).toBe('say &quot;hello&quot;');
    });

    it('escapes single quotes', () => {
      expect(escapeHtml("it's")).toBe('it&#39;s');
    });

    it('escapes all special characters together', () => {
      expect(escapeHtml('<a href="x" onclick=\'alert(1)\'>&')).toBe(
        '&lt;a href=&quot;x&quot; onclick=&#39;alert(1)&#39;&gt;&amp;'
      );
    });

    it('returns empty string for null', () => {
      expect(escapeHtml(null)).toBe('');
    });

    it('returns empty string for undefined', () => {
      expect(escapeHtml(undefined)).toBe('');
    });

    it('returns original for non-string types', () => {
      expect(escapeHtml(123)).toBe(123);
    });

    it('returns empty string for empty input', () => {
      expect(escapeHtml('')).toBe('');
    });

    it('returns safe string unchanged', () => {
      expect(escapeHtml('hello world')).toBe('hello world');
    });
  });

  // ============================================================================
  // createElement
  // ============================================================================

  describe('createElement', () => {
    it('creates element with tag', () => {
      const el = createElement('div');

      expect(el.tagName).toBe('DIV');
    });

    it('sets className', () => {
      const el = createElement('div', { className: 'test-class' });

      expect(el.className).toBe('test-class');
    });

    it('sets id', () => {
      const el = createElement('div', { id: 'test-id' });

      expect(el.id).toBe('test-id');
    });

    it('sets text content', () => {
      const el = createElement('span', { text: 'Hello' });

      expect(el.textContent).toBe('Hello');
    });

    it('sets innerHTML', () => {
      const el = createElement('div', { html: '<span>Test</span>' });

      expect(el.innerHTML).toBe('<span>Test</span>');
    });

    it('sets attributes', () => {
      const el = createElement('input', {
        attributes: { type: 'text', placeholder: 'Enter text' }
      });

      expect(el.getAttribute('type')).toBe('text');
      expect(el.getAttribute('placeholder')).toBe('Enter text');
    });

    it('sets styles', () => {
      const el = createElement('div', {
        styles: { color: 'red', fontSize: '16px' }
      });

      expect(el.style.color).toBe('red');
      expect(el.style.fontSize).toBe('16px');
    });

    it('adds event listeners', () => {
      const onClick = vi.fn();
      const el = createElement('button', {
        listeners: { click: onClick }
      });

      el.click();

      expect(onClick).toHaveBeenCalled();
    });

    it('appends to parent', () => {
      const parent = document.createElement('div');
      const el = createElement('span', { parent });

      expect(parent.contains(el)).toBe(true);
    });

    it('creates SVG elements', () => {
      const svg = createElement('svg');

      expect(svg.namespaceURI).toBe('http://www.w3.org/2000/svg');
      expect(svg.getAttribute('xmlns')).toBe('http://www.w3.org/2000/svg');
    });

    it('creates SVG path elements', () => {
      const path = createElement('path', {
        attributes: { d: 'M0 0 L10 10' }
      });

      expect(path.namespaceURI).toBe('http://www.w3.org/2000/svg');
    });
  });

  // ============================================================================
  // createFileInput
  // ============================================================================

  describe('createFileInput', () => {
    it('creates hidden file input', () => {
      const input = createFileInput({ accept: '.mp3,.wav' });

      expect(input.type).toBe('file');
      expect(input.accept).toBe('.mp3,.wav');
      expect(input.style.display).toBe('none');
    });

    it('sets multiple attribute', () => {
      const input = createFileInput({ accept: '*', multiple: true });

      expect(input.multiple).toBe(true);
    });

    it('attaches onChange listener', () => {
      const onChange = vi.fn();
      const input = createFileInput({ accept: '*', onChange });

      input.dispatchEvent(new Event('change'));

      expect(onChange).toHaveBeenCalled();
    });

    it('appends to parent', () => {
      const parent = document.createElement('div');
      createFileInput({ accept: '*', parent });

      expect(parent.querySelector('input[type="file"]')).not.toBeNull();
    });
  });

  // ============================================================================
  // ============================================================================

  // ============================================================================
  // Visibility utilities
  // ============================================================================

  describe('show', () => {
    it('removes hide class from element', () => {
      element.classList.add('hide-animated');
      show(element);

      expect(element.classList.contains('hide-animated')).toBe(false);
    });

    it('removes custom hide class', () => {
      element.classList.add('custom-hide');
      show(element, 'custom-hide');

      expect(element.classList.contains('custom-hide')).toBe(false);
    });

    it('handles array of elements', () => {
      const el2 = document.createElement('div');
      element.classList.add('hide-animated');
      el2.classList.add('hide-animated');

      show([element, el2]);

      expect(element.classList.contains('hide-animated')).toBe(false);
      expect(el2.classList.contains('hide-animated')).toBe(false);
    });

    it('handles null elements in array', () => {
      expect(() => show([element, null])).not.toThrow();
    });

    it('returns true', () => {
      expect(show(element)).toBe(true);
    });
  });

  describe('hide', () => {
    it('adds hide class to element', () => {
      hide(element);

      expect(element.classList.contains('hide-animated')).toBe(true);
    });

    it('adds custom hide class', () => {
      hide(element, 'custom-hide');

      expect(element.classList.contains('custom-hide')).toBe(true);
    });

    it('handles array of elements', () => {
      const el2 = document.createElement('div');
      hide([element, el2]);

      expect(element.classList.contains('hide-animated')).toBe(true);
      expect(el2.classList.contains('hide-animated')).toBe(true);
    });

    it('returns true', () => {
      expect(hide(element)).toBe(true);
    });
  });

  // ============================================================================
  // Button utilities
  // ============================================================================

  describe('createIconButton', () => {
    it('creates a small default button with the icon and its tooltip', () => {
      const btn = createIconButton({
        icon: 'play-fill',
        tooltip: 'Play'
      });

      expect(btn.className).toBe('button button--sm button--icon');
      expect(btn.dataset.tooltip).toBe('Play');
      expect(btn.hasAttribute('title')).toBe(false);
      expect(btn.querySelector('i.icon.icon-play-fill svg')).not.toBeNull();
    });

    it('uses custom variant and size', () => {
      const btn = createIconButton({
        icon: 'stop-fill',
        variant: 'primary',
        size: 'md'
      });

      expect(btn.className).toBe('button button--primary button--icon');
    });
  });

  // ============================================================================
  // togglePair / createVisibilityMixin
  // ============================================================================

  describe('togglePair', () => {
    it('shows first and hides second', () => {
      const el1 = document.createElement('div');
      const el2 = document.createElement('div');
      el1.classList.add('hide');

      togglePair(el1, el2);

      expect(el1.classList.contains('hide')).toBe(false);
      expect(el2.classList.contains('hide')).toBe(true);
    });

    it('handles null elements', () => {
      expect(() => togglePair(null, null)).not.toThrow();
    });

    it('uses custom hide class', () => {
      const el1 = document.createElement('div');
      const el2 = document.createElement('div');
      el1.classList.add('hidden');

      togglePair(el1, el2, 'hidden');

      expect(el1.classList.contains('hidden')).toBe(false);
      expect(el2.classList.contains('hidden')).toBe(true);
    });
  });

  describe('createVisibilityMixin', () => {
    it('creates show/hide methods', () => {
      const mixin = createVisibilityMixin(element);

      expect(typeof mixin.show).toBe('function');
      expect(typeof mixin.hide).toBe('function');
    });

    it('show removes hide class', () => {
      element.classList.add('hide');
      const mixin = createVisibilityMixin(element);

      mixin.show();

      expect(element.classList.contains('hide')).toBe(false);
    });

    it('hide adds hide class', () => {
      const mixin = createVisibilityMixin(element);

      mixin.hide();

      expect(element.classList.contains('hide')).toBe(true);
    });

    it('uses custom hide class', () => {
      const mixin = createVisibilityMixin(element, 'invisible');

      mixin.hide();

      expect(element.classList.contains('invisible')).toBe(true);
    });
  });
});
