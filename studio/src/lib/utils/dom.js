import { SLIDER_THUMB_WIDTH } from '../../config/ui';
import { icon as iconMarkup } from '../../ui/icon/Icon';
import { buttonClass } from '../../ui/button/Button';

const SVG_TAGS = ['svg', 'path', 'line'];

const HTML_ESCAPE_MAP = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
};

/**
 * Escape HTML special characters to prevent XSS
 * @param {string} str - String to escape
 * @returns {string} Escaped string safe for innerHTML
 */
export const escapeHtml = str => {
  if (typeof str !== 'string') {
    return str ?? '';
  }

  return str.replace(/[&<>"']/g, char => HTML_ESCAPE_MAP[char]);
};

/**
 * Get X position relative to navigator container (with slider offset)
 * @param {MouseEvent} event
 * @param {Element} navigatorEl
 * @returns {number}
 */
export const getNavigatorX = (event, navigatorEl) =>
  event.clientX - navigatorEl.getBoundingClientRect().left - SLIDER_THUMB_WIDTH / 2;

/**
 * Get timeline posX from clientX using a reference element and current scroll
 * @param {number} clientX
 * @param {Element} element
 * @param {number} scrollOffset
 * @returns {number}
 */
export const getTimelinePosXFromClientX = (clientX, element, scrollOffset = 0) =>
  clientX - element.getBoundingClientRect().left + scrollOffset;

export const createElement = (tag, config = {}) => {
  const {
    className,
    id,
    text,
    html,
    attributes = {},
    styles = {},
    listeners = {},
    parent
  } = config;

  const isSvg = SVG_TAGS.includes(tag);
  const element = isSvg
    ? document.createElementNS('http://www.w3.org/2000/svg', tag)
    : document.createElement(tag);

  if (tag === 'svg') {
    element.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  }

  if (className) {
    element.className = className;
  }

  if (id) {
    element.id = id;
  }

  if (text) {
    element.textContent = text;
  }

  if (html) {
    element.innerHTML = html;
  }

  Object.entries(attributes).forEach(([key, value]) => {
    if (isSvg) {
      element.setAttributeNS(null, key, value);
    } else {
      element.setAttribute(key, value);
    }
  });

  Object.entries(styles).forEach(([key, value]) => {
    element.style[key] = value;
  });

  Object.entries(listeners).forEach(([event, handler]) => {
    element.addEventListener(event, handler, false);
  });

  if (parent) {
    parent.appendChild(element);
  }

  return element;
};

export const createFileInput = ({ accept, multiple = false, onChange, parent }) => {
  return createElement('input', {
    attributes: {
      type: 'file',
      accept,
      ...(multiple && { multiple: 'multiple' })
    },
    styles: { display: 'none' },
    listeners: onChange ? { change: onChange } : {},
    parent
  });
};

export const show = (elements, hideClass = 'hide-animated') => {
  const nodes = Array.isArray(elements) ? elements : [elements];

  nodes.forEach(node => {
    if (node) {
      node.classList.remove(hideClass);
    }
  });

  return true;
};

export const hide = (elements, hideClass = 'hide-animated') => {
  const nodes = Array.isArray(elements) ? elements : [elements];

  nodes.forEach(node => {
    if (node) {
      node.classList.add(hideClass);
    }
  });

  return true;
};

/** An icon-only button; `tooltip` shows on hover (ui/tooltip) */
export const createIconButton = ({
  icon,
  tooltip,
  attrs = {},
  onClick,
  variant = 'default',
  size = 'sm',
  parent
}) => {
  return createElement('button', {
    className: buttonClass({ variant, size, iconOnly: true }),
    html: iconMarkup(icon),
    attributes: { ...(tooltip ? { 'data-tooltip': tooltip } : {}), ...attrs },
    listeners: onClick ? { click: onClick } : {},
    parent
  });
};

export const togglePair = ($show, $hide, hideClass = 'hide') => {
  if ($show) {
    $show.classList.remove(hideClass);
  }

  if ($hide) {
    $hide.classList.add(hideClass);
  }
};

export const createVisibilityMixin = ($el, hideClass = 'hide') => ({
  show() {
    $el.classList.remove(hideClass);
  },
  hide() {
    $el.classList.add(hideClass);
  }
});
