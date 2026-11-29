'use client';

// Nothing imports this package until UI-2 composes it (see the breakout rooms UI-1 brief).
// fallow-ignore-file unused-file

import { GitFork } from 'lucide-react';

import { chatroomIndustrialButtonPrimaryClassName } from '../../../components/shared/industrialDialogStyles';

/** No breakout rooms yet: one dashed panel, one primary create action. */
export function BreakoutRoomsEmptyState({
  onCreate,
  disabled,
}: {
  onCreate: () => void;
  disabled: boolean;
}) {
  return (
    <div
      data-testid="breakout-rooms-empty"
      className="m-3 flex flex-col items-center gap-3 border-2 border-dashed border-chatroom-border p-8 text-center"
    >
      <GitFork size={40} aria-hidden className="text-chatroom-text-muted" />
      <p className="text-sm font-bold">No breakout rooms yet</p>
      <p className="max-w-md text-xs text-chatroom-text-muted">
        Breakout rooms run separate work in their own container, with their own workspace,
        conversation and team. Create one to work in parallel.
      </p>
      <button
        type="button"
        onClick={onCreate}
        disabled={disabled}
        className={`${chatroomIndustrialButtonPrimaryClassName} disabled:cursor-not-allowed disabled:opacity-50`}
      >
        New breakout room
      </button>
    </div>
  );
}
