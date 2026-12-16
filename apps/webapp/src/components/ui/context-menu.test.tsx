import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from './context-menu';

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

function menuPositionerStyle() {
  const popup = document.querySelector('[data-slot="context-menu-content"]');
  if (!popup?.parentElement) throw new Error('The context menu is closed.');
  return popup.parentElement.getAttribute('style') ?? '';
}

describe('ContextMenu', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders an opaque sharp industrial surface and preserves item callbacks', () => {
    const onClick = vi.fn();
    render(
      <ContextMenu open>
        <ContextMenuTrigger>Open</ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem onClick={onClick}>Item</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    );
    expect(screen.getByText('Item').closest('[data-slot="context-menu-content"]')).toHaveClass(
      'bg-chatroom-bg-primary',
      'rounded-none'
    );
    expect(screen.getByText('Item')).toHaveClass('rounded-none', 'focus:bg-chatroom-bg-hover');
    fireEvent.click(screen.getByText('Item'));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('anchors the content to the given anchor element', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      rect(16, 320, 200, 28)
    );
    const anchor = document.createElement('div');
    render(
      <ContextMenu open>
        <ContextMenuTrigger>Open</ContextMenuTrigger>
        <ContextMenuContent anchor={anchor}>
          <ContextMenuItem>Item</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    );

    await waitFor(() => {
      const style = menuPositionerStyle();
      expect(style).toContain('--anchor-width: 200px');
      expect(style).toContain('--anchor-height: 28px');
    });
  });
});
