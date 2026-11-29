import type { CSSProperties } from 'react';

/**
 * Reserves the software keyboard's height at the bottom of the layout that owns both the
 * chat composer and the workspace bottom bar.
 *
 * Apply this to the layout root (the chatroom column), never to the bar: the padding shortens
 * the flex column, so the composer and the bar below it stay in flow. The bar's top edge then
 * equals the composer's bottom edge by construction and no translate can move it over the input.
 */
export function getKeyboardInsetLayoutStyle(keyboardInsetPx: number): CSSProperties {
  if (keyboardInsetPx <= 0) return {};
  return { paddingBottom: `${keyboardInsetPx}px` };
}
