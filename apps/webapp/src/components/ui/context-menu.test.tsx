import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from './context-menu';

function TestContextMenuTrigger({
  onClick,
  disabled,
}: {
  onClick?: () => void;
  disabled?: boolean;
}) {
  return (
    <ContextMenu disabled={disabled}>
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

  it('renders menu items when open', () => {
    render(
      <ContextMenu open>
        <ContextMenuTrigger render={<button type="button" />}>Open</ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem>Item 1</ContextMenuItem>
          <ContextMenuItem>Item 2</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    );
    expect(screen.getByText('Item 1')).toBeInTheDocument();
    expect(screen.getByText('Item 2')).toBeInTheDocument();
  });

  it('renders label inside group without GroupLabel context error', () => {
    render(
      <ContextMenu open>
        <ContextMenuTrigger render={<button type="button" />}>Open</ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuGroup>
            <ContextMenuLabel>Section</ContextMenuLabel>
            <ContextMenuItem>Item</ContextMenuItem>
          </ContextMenuGroup>
        </ContextMenuContent>
      </ContextMenu>
    );
    expect(screen.getByText('Section')).toBeInTheDocument();
    expect(screen.getByText('Item')).toBeInTheDocument();
  });

  it('renders checkbox, radio, separator and shortcut parts when open', () => {
    render(
      <ContextMenu open>
        <ContextMenuTrigger render={<button type="button" />}>Open</ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuCheckboxItem checked>Show hidden</ContextMenuCheckboxItem>
          <ContextMenuRadioGroup value="alpha">
            <ContextMenuRadioItem value="alpha">Alpha</ContextMenuRadioItem>
          </ContextMenuRadioGroup>
          <ContextMenuSeparator />
          <ContextMenuItem>
            Edit <ContextMenuShortcut>⌘E</ContextMenuShortcut>
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    );
    expect(screen.getByText('Show hidden')).toBeInTheDocument();
    expect(screen.getByText('Alpha')).toBeInTheDocument();
    expect(screen.getByText('⌘E')).toBeInTheDocument();
  });

  it('calls onSelect when menu item is clicked', async () => {
    const onSelect = vi.fn();
    render(
      <ContextMenu open>
        <ContextMenuTrigger render={<button type="button" />}>Open</ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem onSelect={onSelect}>Edit</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    );

    await userEvent.click(screen.getByText('Edit'));
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('opens the menu on right click without calling the trigger click handler', () => {
    const onClick = vi.fn();
    render(<TestContextMenuTrigger onClick={onClick} />);
    const trigger = screen.getByTestId('trigger');

    fireEvent.contextMenu(trigger);

    expect(screen.getByText('Item')).toBeInTheDocument();
    expect(onClick).not.toHaveBeenCalled();
  });

  it('opens the menu for a keyboard contextmenu event on the focused trigger', () => {
    const onClick = vi.fn();
    render(<TestContextMenuTrigger onClick={onClick} />);
    const trigger = screen.getByTestId('trigger');

    trigger.focus();
    // Browsers dispatch contextmenu for the Menu key and Shift+F10.
    fireEvent.contextMenu(trigger, { button: -1 });

    expect(screen.getByText('Item')).toBeInTheDocument();
    expect(onClick).not.toHaveBeenCalled();
  });

  it('renders submenu parts inside an open menu', () => {
    render(
      <ContextMenu open>
        <ContextMenuTrigger render={<button type="button" />}>Open</ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuSub>
            <ContextMenuSubTrigger>More</ContextMenuSubTrigger>
            <ContextMenuSubContent>
              <ContextMenuItem>Nested</ContextMenuItem>
            </ContextMenuSubContent>
          </ContextMenuSub>
        </ContextMenuContent>
      </ContextMenu>
    );

    expect(screen.getByText('More')).toBeInTheDocument();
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

  it('does not suppress the release click when the context menu is disabled', () => {
    vi.useFakeTimers();
    const onClick = vi.fn();
    render(<TestContextMenuTrigger onClick={onClick} disabled />);
    const trigger = screen.getByTestId('trigger');

    act(() => {
      fireEvent.touchStart(trigger, { touches: [{ clientX: 10, clientY: 10 }] });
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

  it('does not arm the guard for a multi-touch gesture', () => {
    vi.useFakeTimers();
    const onClick = vi.fn();
    render(<TestContextMenuTrigger onClick={onClick} />);
    const trigger = screen.getByTestId('trigger');

    act(() => {
      fireEvent.touchStart(trigger, {
        touches: [
          { clientX: 10, clientY: 10 },
          { clientX: 40, clientY: 10 },
        ],
      });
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

  it('clears a pending release guard on key down', () => {
    vi.useFakeTimers();
    const onClick = vi.fn();
    render(<TestContextMenuTrigger onClick={onClick} />);
    const trigger = screen.getByTestId('trigger');

    act(() => {
      fireEvent.touchStart(trigger, { touches: [{ clientX: 10, clientY: 10 }] });
      vi.advanceTimersByTime(600);
      fireEvent.touchEnd(trigger);
    });
    fireEvent.keyDown(trigger, { key: 'Escape' });
    fireEvent.click(trigger);

    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('clears a pending release guard on pointer down', () => {
    vi.useFakeTimers();
    const onClick = vi.fn();
    render(<TestContextMenuTrigger onClick={onClick} />);
    const trigger = screen.getByTestId('trigger');

    act(() => {
      fireEvent.touchStart(trigger, { touches: [{ clientX: 10, clientY: 10 }] });
      vi.advanceTimersByTime(600);
      fireEvent.touchEnd(trigger);
    });
    fireEvent.pointerDown(trigger);
    fireEvent.click(trigger);

    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
