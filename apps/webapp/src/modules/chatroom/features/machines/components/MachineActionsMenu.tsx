'use client';

import { MoreHorizontal } from 'lucide-react';
import React from 'react';

import type { MachineAction } from './machineActions';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

export interface MachineActionsMenuProps {
  actions: MachineAction[];
  triggerRef?: React.Ref<HTMLButtonElement>;
}

/**
 * Item styling for one descriptor. A disabled item is dimmed by its label colour and
 * keeps full opacity, so its reason stays readable. Only an enabled destructive item
 * takes the error colour.
 */
function itemClassName(action: MachineAction): string {
  if (action.disabled) return 'text-chatroom-text-secondary data-disabled:opacity-100';
  return action.destructive ? 'text-chatroom-status-error' : '';
}

/** One-line reason under a disabled label; renders nothing for an enabled action. */
function DisabledReason({ action }: { action: MachineAction }) {
  if (!action.disabled) return null;
  const reason = action.disabledReason;
  if (!reason) return null;
  return (
    <span
      data-testid={`machine-action-reason-${action.id}`}
      className="mt-0.5 block max-w-[15rem] text-[10px] leading-snug text-chatroom-text-muted"
    >
      {reason}
    </span>
  );
}

const renderItem = (action: MachineAction) => (
  <DropdownMenuItem
    key={action.id}
    data-testid={`machine-action-${action.id}`}
    disabled={action.disabled}
    onSelect={action.onSelect}
    className={itemClassName(action)}
  >
    <action.icon size={14} className="shrink-0" />
    <span className="min-w-0 flex-1">
      <span className="block">{action.label}</span>
      <DisabledReason action={action} />
    </span>
  </DropdownMenuItem>
);

/**
 * Descriptor-driven per-card actions menu. Safe actions render first; destructive
 * ones follow a separator. A descriptor may be unavailable: the item keeps its slot,
 * carries aria-disabled, and shows its one-line reason under the label. Base UI keeps
 * disabled items focusable, so arrow keys still reach the reason.
 *
 * Deliberate override: `data-disabled:opacity-100` replaces the primitive's
 * `data-disabled:opacity-50`. At 50% the 10 px reason falls below 4.5:1 on the light
 * panel. The dimmed label carries the disabled signal instead.
 */
export function MachineActionsMenu({ actions, triggerRef }: MachineActionsMenuProps) {
  const safeActions = actions.filter((action) => !action.destructive);
  const destructiveActions = actions.filter((action) => action.destructive);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        ref={triggerRef}
        aria-label="Machine actions"
        data-testid="machine-actions-trigger"
        className="flex h-10 w-10 items-center justify-center text-chatroom-text-muted hover:bg-chatroom-bg-hover hover:text-chatroom-text-primary sm:h-8 sm:w-8"
      >
        <MoreHorizontal size={16} />
      </DropdownMenuTrigger>
      {/* Actions move focus themselves (inline editor, dialog); returning it to the
          trigger would steal it from the control the action just opened. */}
      <DropdownMenuContent align="end" finalFocus={false}>
        {safeActions.map(renderItem)}
        {destructiveActions.length > 0 && <DropdownMenuSeparator />}
        {destructiveActions.map(renderItem)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
