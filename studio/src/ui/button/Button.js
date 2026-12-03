// @ts-check

/**
 * @typedef {'default' | 'primary' | 'danger' | 'danger-quiet' | 'ghost'} ButtonVariant
 * @typedef {'sm' | 'md' | 'lg'} ButtonSize
 */

/**
 * Classes of a button, for templates and for elements whose variant changes.
 * @param {{ variant?: ButtonVariant, size?: ButtonSize, iconOnly?: boolean, className?: string }} [options]
 * @returns {string}
 */
export const buttonClass = ({
  variant = 'default',
  size = 'md',
  iconOnly = false,
  className = ''
} = {}) =>
  [
    'button',
    variant !== 'default' && `button--${variant}`,
    size !== 'md' && `button--${size}`,
    iconOnly && 'button--icon',
    className
  ]
    .filter(Boolean)
    .join(' ');
