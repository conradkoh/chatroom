'use client';

import { ContextMenu as ContextMenuPrimitive } from '@base-ui/react/context-menu';
import type { BaseUIEvent } from '@base-ui/react/types';
import { CheckIcon, ChevronRightIcon } from 'lucide-react';
import * as React from 'react';

import { cn } from '@/lib/utils';

// Mirror Base UI's ContextMenuTrigger long-press constants so the release-click
// guard starts and clears with the menu's own long-press timer.
const LONG_PRESS_DELAY_MS = 500;
const LONG_PRESS_MOVE_THRESHOLD_PX = 10;
// Base UI sets this attribute on the trigger while the menu is open.
const TRIGGER_OPEN_ATTRIBUTE = 'data-popup-open';

type TriggerProps = ContextMenuPrimitive.Trigger.Props;
type TriggerTouchHandler = NonNullable<TriggerProps['onTouchStart']>;
type TriggerPointerHandler = NonNullable<TriggerProps['onPointerDown']>;
type TriggerKeyHandler = NonNullable<TriggerProps['onKeyDown']>;
type TriggerClickHandler = NonNullable<TriggerProps['onClickCapture']>;

/** A finger still held on the trigger. The timer and origin always exist together. */
type ActiveLongPress = { origin: { x: number; y: number }; timer: ReturnType<typeof setTimeout> };

function ContextMenu({ ...props }: ContextMenuPrimitive.Root.Props) {
  return <ContextMenuPrimitive.Root data-slot="context-menu" {...props} />;
}

function ContextMenuPortal({ ...props }: ContextMenuPrimitive.Portal.Props) {
  return <ContextMenuPrimitive.Portal data-slot="context-menu-portal" {...props} />;
}

// The trigger carries no default select-none: consumers wrap selectable desktop
// text (sidebar rows, file lists, command palette items) in this trigger.
function ContextMenuTrigger({
  onTouchStart,
  onTouchMove,
  onTouchEnd,
  onTouchCancel,
  onClickCapture,
  onPointerDown,
  onKeyDown,
  ...props
}: TriggerProps) {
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
    // The long-press timer also fires when the menu cannot open, for example
    // when the menu is disabled. Suppress the click only when the menu opened.
    if (!event.currentTarget.hasAttribute(TRIGGER_OPEN_ATTRIBUTE)) return;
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

function ContextMenuContent({
  align = 'start',
  alignOffset = 0,
  side = 'bottom',
  sideOffset = 4,
  className,
  ...props
}: ContextMenuPrimitive.Popup.Props &
  Pick<ContextMenuPrimitive.Positioner.Props, 'align' | 'alignOffset' | 'side' | 'sideOffset'>) {
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Positioner
        className="isolate z-50 outline-none"
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
      >
        <ContextMenuPrimitive.Popup
          data-slot="context-menu-content"
          className={cn(
            'z-50 max-h-(--available-height) min-w-32 w-max origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-md bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 outline-none data-[side=bottom]:slide-in-from-top-2 data-[side=inline-end]:slide-in-from-left-2 data-[side=inline-start]:slide-in-from-right-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:overflow-hidden data-closed:fade-out-0 data-closed:zoom-out-95',
            className
          )}
          {...props}
        />
      </ContextMenuPrimitive.Positioner>
    </ContextMenuPrimitive.Portal>
  );
}

function ContextMenuGroup({ ...props }: ContextMenuPrimitive.Group.Props) {
  return <ContextMenuPrimitive.Group data-slot="context-menu-group" {...props} />;
}

function ContextMenuLabel({
  className,
  inset,
  ...props
}: ContextMenuPrimitive.GroupLabel.Props & {
  inset?: boolean;
}) {
  return (
    <ContextMenuPrimitive.GroupLabel
      data-slot="context-menu-label"
      data-inset={inset}
      className={cn(
        'px-2 py-1.5 text-xs font-medium text-muted-foreground data-inset:pl-8',
        className
      )}
      {...props}
    />
  );
}

function ContextMenuItem({
  className,
  inset,
  variant = 'default',
  onSelect,
  onClick,
  ...props
}: ContextMenuPrimitive.Item.Props & {
  inset?: boolean;
  variant?: 'default' | 'destructive';
  onSelect?: (event: Event) => void;
}) {
  const handleClick = React.useCallback(
    (event: BaseUIEvent<React.MouseEvent<HTMLDivElement>>) => {
      onClick?.(event);
      onSelect?.(event.nativeEvent);
    },
    [onClick, onSelect]
  );

  return (
    <ContextMenuPrimitive.Item
      data-slot="context-menu-item"
      data-inset={inset}
      data-variant={variant}
      className={cn(
        "group/context-menu-item relative flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-inset:pl-8 data-[variant=destructive]:text-destructive data-[variant=destructive]:focus:bg-destructive/10 data-[variant=destructive]:focus:text-destructive dark:data-[variant=destructive]:focus:bg-destructive/20 data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 data-[variant=destructive]:*:[svg]:text-destructive",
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
  inset,
  ...props
}: ContextMenuPrimitive.CheckboxItem.Props & {
  inset?: boolean;
}) {
  return (
    <ContextMenuPrimitive.CheckboxItem
      data-slot="context-menu-checkbox-item"
      data-inset={inset}
      className={cn(
        "relative flex cursor-pointer items-center gap-2 rounded-sm py-1.5 pr-8 pl-2 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground focus:**:text-accent-foreground data-inset:pl-8 data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      checked={checked}
      {...props}
    >
      <span
        className="pointer-events-none absolute right-2 flex items-center justify-center"
        data-slot="context-menu-checkbox-item-indicator"
      >
        <ContextMenuPrimitive.CheckboxItemIndicator>
          <CheckIcon />
        </ContextMenuPrimitive.CheckboxItemIndicator>
      </span>
      {children}
    </ContextMenuPrimitive.CheckboxItem>
  );
}

function ContextMenuRadioGroup({ ...props }: ContextMenuPrimitive.RadioGroup.Props) {
  return <ContextMenuPrimitive.RadioGroup data-slot="context-menu-radio-group" {...props} />;
}

function ContextMenuRadioItem({
  className,
  children,
  inset,
  ...props
}: ContextMenuPrimitive.RadioItem.Props & {
  inset?: boolean;
}) {
  return (
    <ContextMenuPrimitive.RadioItem
      data-slot="context-menu-radio-item"
      data-inset={inset}
      className={cn(
        "relative flex cursor-pointer items-center gap-2 rounded-sm py-1.5 pr-8 pl-2 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground focus:**:text-accent-foreground data-inset:pl-8 data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    >
      <span
        className="pointer-events-none absolute right-2 flex items-center justify-center"
        data-slot="context-menu-radio-item-indicator"
      >
        <ContextMenuPrimitive.RadioItemIndicator>
          <CheckIcon />
        </ContextMenuPrimitive.RadioItemIndicator>
      </span>
      {children}
    </ContextMenuPrimitive.RadioItem>
  );
}

function ContextMenuSeparator({ className, ...props }: ContextMenuPrimitive.Separator.Props) {
  return (
    <ContextMenuPrimitive.Separator
      data-slot="context-menu-separator"
      className={cn('-mx-1 my-1 h-px bg-border', className)}
      {...props}
    />
  );
}

function ContextMenuShortcut({ className, ...props }: React.ComponentProps<'span'>) {
  return (
    <span
      data-slot="context-menu-shortcut"
      className={cn(
        'ml-auto text-xs tracking-widest text-muted-foreground group-focus/context-menu-item:text-accent-foreground',
        className
      )}
      {...props}
    />
  );
}

function ContextMenuSub({ ...props }: ContextMenuPrimitive.SubmenuRoot.Props) {
  return <ContextMenuPrimitive.SubmenuRoot data-slot="context-menu-sub" {...props} />;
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
        "flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-inset:pl-8 data-popup-open:bg-accent data-popup-open:text-accent-foreground data-open:bg-accent data-open:text-accent-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    >
      {children}
      <ChevronRightIcon className="ml-auto" />
    </ContextMenuPrimitive.SubmenuTrigger>
  );
}

function ContextMenuSubContent({
  align = 'start',
  alignOffset = -3,
  side = 'right',
  sideOffset = 0,
  className,
  ...props
}: React.ComponentProps<typeof ContextMenuContent>) {
  return (
    <ContextMenuContent
      data-slot="context-menu-sub-content"
      className={cn('w-auto min-w-[96px] shadow-lg', className)}
      align={align}
      alignOffset={alignOffset}
      side={side}
      sideOffset={sideOffset}
      {...props}
    />
  );
}

export {
  ContextMenu,
  ContextMenuPortal,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuLabel,
  ContextMenuItem,
  ContextMenuCheckboxItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubTrigger,
  ContextMenuSubContent,
};
