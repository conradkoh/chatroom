import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from './context-menu';

import { contextMenuPositionerStyle, domRect } from '@/test-utils';

function TestContextMenuTrigger({ onClick }: { onClick?: () => void }) {
  return (
    <ContextMenu>
      <ContextMenuTrigger data-testid="trigger" render={<button type="button" onClick={onClick} />}>
        Open
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem>Item</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

describe('ContextMenu', () => {
  afterEach(() => {
    vi.useRealTimers();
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

  it('does not make the trigger unselectable by default', () => {
    render(
      <ContextMenu>
        <ContextMenuTrigger data-testid="trigger">Open</ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem>Item</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    );

    expect(screen.getByTestId('trigger')).not.toHaveClass('select-none');
  });

  it('opens the menu on a touch long press without calling the trigger click handler', () => {
    vi.useFakeTimers();
    const onClick = vi.fn();
    render(<TestContextMenuTrigger onClick={onClick} />);
    const trigger = screen.getByTestId('trigger');

    act(() => {
      fireEvent.touchStart(trigger, { touches: [{ clientX: 10, clientY: 10 }] });
    });
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(screen.getByText('Item')).toBeInTheDocument();

    act(() => {
      fireEvent.touchEnd(trigger);
      fireEvent.click(trigger);
    });

    expect(onClick).not.toHaveBeenCalled();
  });

  it('still calls the trigger click handler on a short tap', () => {
    const onClick = vi.fn();
    render(<TestContextMenuTrigger onClick={onClick} />);
    const trigger = screen.getByTestId('trigger');

    fireEvent.touchStart(trigger, { touches: [{ clientX: 10, clientY: 10 }] });
    fireEvent.touchEnd(trigger);
    fireEvent.click(trigger);

    expect(onClick).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Item')).not.toBeInTheDocument();
  });

  it('does not suppress the next gesture when a long press emits no release click', () => {
    vi.useFakeTimers();
    const onClick = vi.fn();
    render(<TestContextMenuTrigger onClick={onClick} />);
    const trigger = screen.getByTestId('trigger');

    act(() => {
      fireEvent.touchStart(trigger, { touches: [{ clientX: 10, clientY: 10 }] });
      vi.advanceTimersByTime(600);
      fireEvent.touchEnd(trigger);
    });

    act(() => {
      fireEvent.touchStart(trigger, { touches: [{ clientX: 10, clientY: 10 }] });
      fireEvent.touchEnd(trigger);
      fireEvent.click(trigger);
    });

    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('keeps the release click when the finger moves past the long press threshold', () => {
    vi.useFakeTimers();
    const onClick = vi.fn();
    render(<TestContextMenuTrigger onClick={onClick} />);
    const trigger = screen.getByTestId('trigger');

    act(() => {
      fireEvent.touchStart(trigger, { touches: [{ clientX: 10, clientY: 10 }] });
      fireEvent.touchMove(trigger, { touches: [{ clientX: 40, clientY: 10 }] });
    });
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(screen.queryByText('Item')).not.toBeInTheDocument();

    act(() => {
      fireEvent.touchEnd(trigger);
      fireEvent.click(trigger);
    });

    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('keeps the long press guard when the finger moves less than 10 px per axis', () => {
    vi.useFakeTimers();
    const onClick = vi.fn();
    render(<TestContextMenuTrigger onClick={onClick} />);
    const trigger = screen.getByTestId('trigger');

    act(() => {
      fireEvent.touchStart(trigger, { touches: [{ clientX: 10, clientY: 10 }] });
      fireEvent.touchMove(trigger, { touches: [{ clientX: 18, clientY: 18 }] });
    });
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(screen.getByText('Item')).toBeInTheDocument();

    act(() => {
      fireEvent.touchEnd(trigger);
      fireEvent.click(trigger);
    });

    expect(onClick).not.toHaveBeenCalled();
  });

  it('does not suppress the click after a cancelled touch', () => {
    vi.useFakeTimers();
    const onClick = vi.fn();
    render(<TestContextMenuTrigger onClick={onClick} />);
    const trigger = screen.getByTestId('trigger');

    act(() => {
      fireEvent.touchStart(trigger, { touches: [{ clientX: 10, clientY: 10 }] });
      fireEvent.touchCancel(trigger);
    });
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(screen.queryByText('Item')).not.toBeInTheDocument();

    fireEvent.click(trigger);

    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
