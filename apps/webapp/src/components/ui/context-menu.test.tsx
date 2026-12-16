import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from './context-menu';

import { contextMenuPositionerStyle, domRect } from '@/test-utils';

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
    // Only the anchor reports a rect, so a 200x28 reading proves the prop is used.
    const anchor = document.createElement('div');
    vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue(domRect(16, 320, 200, 28));
    render(
      <ContextMenu open>
        <ContextMenuTrigger>Open</ContextMenuTrigger>
        <ContextMenuContent anchor={anchor}>
          <ContextMenuItem>Item</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    );

    await waitFor(() => {
      const style = contextMenuPositionerStyle();
      expect(style).toContain('--anchor-width: 200px');
      expect(style).toContain('--anchor-height: 28px');
    });
  });
});
