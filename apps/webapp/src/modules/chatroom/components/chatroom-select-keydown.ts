import type { KeyboardEvent } from 'react';

export function createChatroomSelectKeyDown(onSelect: () => void) {
  return (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelect();
    }
  };
}

/**
 * The select gesture plus the two context-menu gestures a focused row offers.
 * Shift+F10 and the context-menu key open the menu; Enter and Space select.
 */
export function createChatroomMenuKeyDown(onSelect: () => void, onOpenMenu: () => void) {
  const select = createChatroomSelectKeyDown(onSelect);
  return (e: KeyboardEvent) => {
    if ((e.key === 'F10' && e.shiftKey) || e.key === 'ContextMenu') {
      e.preventDefault();
      onOpenMenu();
      return;
    }
    select(e);
  };
}
