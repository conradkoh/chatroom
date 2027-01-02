'use client';

import { ContextMenu as ContextMenuPrimitive } from '@base-ui/react/context-menu';
import { CheckIcon, ChevronRightIcon, CircleIcon } from 'lucide-react';
import * as React from 'react';

import { chatroomDropdownMenuContentClassName } from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

function ContextMenu({ ...props }: ContextMenuPrimitive.Root.Props) {
  return <ContextMenuPrimitive.Root data-slot="context-menu" {...props} />;
}

// Mirrors Base UI's ContextMenuTrigger long press so the click guard starts
// when the menu opens.
const LONG_PRESS_DELAY_MS = 500;
const LONG_PRESS_MOVE_THRESHOLD_PX = 10;

type TriggerProps = ContextMenuPrimitive.Trigger.Props;
type TriggerTouchHandler = NonNullable<TriggerProps['onTouchStart']>;
type TriggerPointerHandler = NonNullable<TriggerProps['onPointerDown']>;
type TriggerKeyHandler = NonNullable<TriggerProps['onKeyDown']>;
type TriggerClickHandler = NonNullable<TriggerProps['onClickCapture']>;

type TouchPoint = { x: number; y: number };

/** A finger that is still held on the trigger. The timer and origin always exist together. */
type ActiveLongPress = { origin: TouchPoint; timer: ReturnType<typeof setTimeout> };

function ContextMenuTrigger({
  onTouchStart,
  onTouchMove,
  onTouchEnd,
  onTouchCancel,
  onClickCapture,
  onPointerDown,
  onKeyDown,
  ...props
}: ContextMenuPrimitive.Trigger.Props) {
  const activeLongPressRef = React.useRef<ActiveLongPress | null>(null);
  const suppressNextClickRef = React.useRef(false);

  const clearLongPress = React.useCallback(() => {
    const active = activeLongPressRef.current;
    if (!active) return;
    clearTimeout(active.timer);
    activeLongPressRef.current = null;
  }, []);

  React.useEffect(() => clearLongPress, [clearLongPress]);

  const handleTouchStart: TriggerTouchHandler = (event) => {
    onTouchStart?.(event);
    // A new gesture is not the release of the previous long press.
    suppressNextClickRef.current = false;
    clearLongPress();
    if (event.touches.length !== 1) return;
    const touch = event.touches[0];
    activeLongPressRef.current = {
      origin: { x: touch.clientX, y: touch.clientY },
      timer: setTimeout(() => {
        activeLongPressRef.current = null;
        // Base UI opens the menu after the same delay. Suppress the release click.
        suppressNextClickRef.current = true;
      }, LONG_PRESS_DELAY_MS),
    };
  };

  const handleTouchMove: TriggerTouchHandler = (event) => {
    onTouchMove?.(event);
    const active = activeLongPressRef.current;
    if (!active || event.touches.length !== 1) return;
    const touch = event.touches[0];
    // Match Base UI's per-axis threshold so the guard clears with its timer.
    const movedX = Math.abs(touch.clientX - active.origin.x) > LONG_PRESS_MOVE_THRESHOLD_PX;
    const movedY = Math.abs(touch.clientY - active.origin.y) > LONG_PRESS_MOVE_THRESHOLD_PX;
    if (movedX || movedY) clearLongPress();
  };

  const handleTouchEnd: TriggerTouchHandler = (event) => {
    onTouchEnd?.(event);
    clearLongPress();
  };

  const handleTouchCancel: TriggerTouchHandler = (event) => {
    onTouchCancel?.(event);
    clearLongPress();
  };

  const handlePointerDown: TriggerPointerHandler = (event) => {
    onPointerDown?.(event);
    suppressNextClickRef.current = false;
  };

  const handleKeyDown: TriggerKeyHandler = (event) => {
    onKeyDown?.(event);
    suppressNextClickRef.current = false;
  };

  const handleClickCapture: TriggerClickHandler = (event) => {
    onClickCapture?.(event);
    if (!suppressNextClickRef.current) return;
    suppressNextClickRef.current = false;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <ContextMenuPrimitive.Trigger
      data-slot="context-menu-trigger"
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchCancel}
      onPointerDown={handlePointerDown}
      onKeyDown={handleKeyDown}
      onClickCapture={handleClickCapture}
      {...props}
    />
  );
}

function ContextMenuGroup({ ...props }: ContextMenuPrimitive.Group.Props) {
  return <ContextMenuPrimitive.Group data-slot="context-menu-group" {...props} />;
}

function ContextMenuPortal({ ...props }: ContextMenuPrimitive.Portal.Props) {
  return <ContextMenuPrimitive.Portal data-slot="context-menu-portal" {...props} />;
}

function ContextMenuSub({ ...props }: ContextMenuPrimitive.SubmenuRoot.Props) {
  return <ContextMenuPrimitive.SubmenuRoot data-slot="context-menu-sub" {...props} />;
}

function ContextMenuRadioGroup({ ...props }: ContextMenuPrimitive.RadioGroup.Props) {
  return <ContextMenuPrimitive.RadioGroup data-slot="context-menu-radio-group" {...props} />;
}

function ContextMenuSubTrigger({
  className,
  inset,
  children,
  ...props
}: ContextMenuPrimitive.SubmenuTrigger.Props & {
  inset?: boolean;
}) {
  return (
    <ContextMenuPrimitive.SubmenuTrigger
      data-slot="context-menu-sub-trigger"
      data-inset={inset}
      className={cn(
        "flex cursor-pointer items-center rounded-none px-2 py-1.5 text-sm outline-hidden select-none focus:bg-chatroom-bg-hover focus:text-chatroom-text-primary data-[inset]:pl-8 data-open:bg-chatroom-bg-hover data-open:text-chatroom-text-primary [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-chatroom-text-muted",
        className
      )}
      {...props}
    >
      {children}
      <ChevronRightIcon className="ml-auto" />
    </ContextMenuPrimitive.SubmenuTrigger>
  );
}

function ContextMenuSubContent({ className, ...props }: ContextMenuPrimitive.Popup.Props) {
  return (
    <ContextMenuPrimitive.Positioner className="isolate z-50">
      <ContextMenuPrimitive.Popup
        data-slot="context-menu-sub-content"
        className={cn(
          `z-50 min-w-[8rem] origin-(--transform-origin) overflow-hidden p-1 shadow-lg data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 ${chatroomDropdownMenuContentClassName}`,
          className
        )}
        {...props}
      />
    </ContextMenuPrimitive.Positioner>
  );
}

function ContextMenuContent({
  className,
  anchor,
  ...props
}: ContextMenuPrimitive.Popup.Props & Pick<ContextMenuPrimitive.Positioner.Props, 'anchor'>) {
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Positioner className="isolate z-50" anchor={anchor}>
        <ContextMenuPrimitive.Popup
          data-slot="context-menu-content"
          className={cn(
            `z-50 max-h-(--available-height) min-w-[8rem] origin-(--transform-origin) overflow-x-hidden overflow-y-auto p-1 shadow-md data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 ${chatroomDropdownMenuContentClassName}`,
            className
          )}
          {...props}
        />
      </ContextMenuPrimitive.Positioner>
    </ContextMenuPrimitive.Portal>
  );
}

function ContextMenuItem({
  className,
  inset,
  variant = 'default',
  onSelect,
  onClick,
  ...props
}: Omit<ContextMenuPrimitive.Item.Props, 'onClick'> & {
  inset?: boolean;
  variant?: 'default' | 'destructive';
  onSelect?: (event: { preventDefault: () => void }) => void;
  onClick?: (event: React.MouseEvent<HTMLDivElement>) => void;
}) {
  const handleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    onClick?.(event);
    if (!event.defaultPrevented) {
      onSelect?.(event);
    }
  };
  return (
    <ContextMenuPrimitive.Item
      data-slot="context-menu-item"
      data-inset={inset}
      data-variant={variant}
      className={cn(
        `relative flex cursor-pointer items-center gap-2 rounded-none px-2 py-1.5 text-sm outline-hidden select-none focus:bg-chatroom-bg-hover focus:text-chatroom-text-primary data-disabled:pointer-events-none data-disabled:opacity-50 data-[inset]:pl-8 data-[variant=destructive]:text-chatroom-status-error data-[variant=destructive]:focus:bg-chatroom-status-error/10 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-chatroom-text-muted`,
        className
      )}
      onClick={handleClick}
      {...props}
    />
  );
}

function ContextMenuCheckboxItem({
  className,
  children,
  checked,
  ...props
}: ContextMenuPrimitive.CheckboxItem.Props) {
  return (
    <ContextMenuPrimitive.CheckboxItem
      data-slot="context-menu-checkbox-item"
      className={cn(
        "relative flex cursor-pointer items-center gap-2 rounded-none py-1.5 pr-2 pl-8 text-sm outline-hidden select-none focus:bg-chatroom-bg-hover focus:text-chatroom-text-primary data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      checked={checked}
      {...props}
    >
      <span className="pointer-events-none absolute left-2 flex size-3.5 items-center justify-center">
        <ContextMenuPrimitive.CheckboxItemIndicator>
          <CheckIcon className="size-4" />
        </ContextMenuPrimitive.CheckboxItemIndicator>
      </span>
      {children}
    </ContextMenuPrimitive.CheckboxItem>
  );
}

function ContextMenuRadioItem({
  className,
  children,
  ...props
}: ContextMenuPrimitive.RadioItem.Props) {
  return (
    <ContextMenuPrimitive.RadioItem
      data-slot="context-menu-radio-item"
      className={cn(
        "relative flex cursor-pointer items-center gap-2 rounded-none py-1.5 pr-2 pl-8 text-sm outline-hidden select-none focus:bg-chatroom-bg-hover focus:text-chatroom-text-primary data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    >
      <span className="pointer-events-none absolute left-2 flex size-3.5 items-center justify-center">
        <ContextMenuPrimitive.RadioItemIndicator>
          <CircleIcon className="size-2 fill-current" />
        </ContextMenuPrimitive.RadioItemIndicator>
      </span>
      {children}
    </ContextMenuPrimitive.RadioItem>
  );
}

function ContextMenuLabel({
  className,
  inset,
  ...props
}: React.ComponentProps<'div'> & {
  inset?: boolean;
}) {
  return (
    <div
      data-slot="context-menu-label"
      data-inset={inset}
      className={cn(
        'px-2 py-1.5 text-sm font-medium text-chatroom-text-primary data-[inset]:pl-8',
        className
      )}
      {...props}
    />
  );
}

function ContextMenuSeparator({ className, ...props }: ContextMenuPrimitive.Separator.Props) {
  return (
    <ContextMenuPrimitive.Separator
      data-slot="context-menu-separator"
      className={cn('-mx-1 my-1 h-px bg-chatroom-border', className)}
      {...props}
    />
  );
}

function ContextMenuShortcut({ className, ...props }: React.ComponentProps<'span'>) {
  return (
    <span
      data-slot="context-menu-shortcut"
      className={cn('ml-auto text-xs tracking-widest text-chatroom-text-muted', className)}
      {...props}
    />
  );
}

export {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuCheckboxItem,
  ContextMenuRadioItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuGroup,
  ContextMenuPortal,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuRadioGroup,
};
