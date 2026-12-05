// @ts-check

/** A Mac reads its shortcuts with ⌘ and symbols, other systems with Ctrl and names */
const isMac = () => {
  const nav = /** @type {Navigator & { userAgentData?: { platform?: string } }} */ (
    globalThis.navigator
  );
  return /Mac|iPhone|iPad/.test(nav?.userAgentData?.platform || nav?.platform || '');
};

const MAC_KEYS = { Mod: '⌘', Shift: '⇧', Alt: '⌥' };

/**
 * A shortcut as this system writes it, for a tooltip: ('Mod', 'Shift', 'Z') reads ⌘⇧Z on a Mac,
 * Ctrl+Shift+Z elsewhere. "Mod" is Ctrl or ⌘, as the shortcuts take either
 * @param {...string} keys
 */
export const formatShortcut = (...keys) =>
  isMac()
    ? keys.map(key => MAC_KEYS[/** @type {keyof typeof MAC_KEYS} */ (key)] ?? key).join('')
    : keys.map(key => (key === 'Mod' ? 'Ctrl' : key)).join('+');
