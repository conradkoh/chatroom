'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import type { FunctionArgs, FunctionReturnType } from 'convex/server';
import { useSessionMutation, useSessionQuery } from 'convex-helpers/react/sessions';
import { memo, useCallback, useEffect, useState, type RefObject } from 'react';

import { CHATROOM_MENU } from './chatroomMenuCopy';
import { EPHEMERAL_ARCHIVE_CONFIRM } from './ephemeral/ephemeralCopy';

import { InlineFeedback } from '@/components/inline-feedback';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useFeedback } from '@/hooks/useFeedback';
import { describeError } from '@/lib/errors';

/** The archive action the backend accepts, derived from the impacts query. */
export type LifecycleAction = FunctionArgs<typeof api.chatrooms.getLifecycleImpacts>['action'];

/**
 * `chatroom` is the main-room dialog. `ephemeral-child` names the machine and
 * copied-workspace removal and keeps the archived child under its parent.
 */
export type LifecycleDialogVariant = 'chatroom' | 'ephemeral-child';

const CHATROOM_ARCHIVE_CONFIRM = {
  title: 'Mark this chat as complete?',
  cancelled: 'Cancel',
  confirm: CHATROOM_MENU.archive,
  busy: 'Marking as complete...',
  failed: 'Could not mark this chatroom as complete. Try again.',
} as const;

/** One impact the backend reports, derived from the query result. */
type LifecycleImpactQueryResult = FunctionReturnType<typeof api.chatrooms.getLifecycleImpacts>;
type LifecycleImpact = LifecycleImpactQueryResult['impacts'][number];
/** The query result, or `undefined` while the dialog is closed. */
type LifecycleImpacts = LifecycleImpactQueryResult | undefined;

function formatImpactLine(impact: LifecycleImpact): string {
  switch (impact.kind) {
    case 'scheduled_prompt':
      return impact.count === 1
        ? '1 scheduled prompt will be disabled'
        : `${impact.count} scheduled prompts will be disabled`;
  }
}

/** The main-room archive copy, including its impacts read. */
function ChatroomArchiveDescription({ impacts }: { impacts: LifecycleImpacts }) {
  const impactLines = impacts?.impacts ?? [];

  if (impacts === undefined) {
    return (
      <AlertDialogDescription render={<div className="space-y-2 text-left" />}>
        <p>Loading...</p>
      </AlertDialogDescription>
    );
  }

  if (impactLines.length === 0) {
    return (
      <AlertDialogDescription render={<div className="space-y-2 text-left" />}>
        <p>This chat will be moved to the Completed tab. You can still view its history.</p>
      </AlertDialogDescription>
    );
  }

  return (
    <AlertDialogDescription render={<div className="space-y-2 text-left" />}>
      <p>The following will be disabled:</p>
      <ul className="list-disc pl-5 space-y-1">
        {impactLines.map((impact) => (
          <li key={impact.kind}>{formatImpactLine(impact)}</li>
        ))}
      </ul>
      <p>The chat will be moved to the Completed tab.</p>
    </AlertDialogDescription>
  );
}

/** Four static facts. A child has no scheduled prompts of its own. */
function EphemeralArchiveDescription() {
  return (
    <AlertDialogDescription render={<div className="space-y-2 text-left" />}>
      <p>The following applies to this chatroom:</p>
      <ul className="list-disc space-y-1 pl-5">
        {EPHEMERAL_ARCHIVE_CONFIRM.facts.map((fact) => (
          <li key={fact}>{fact}</li>
        ))}
      </ul>
    </AlertDialogDescription>
  );
}

export interface LifecycleConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  chatroomId: Id<'chatroom_rooms'>;
  action: LifecycleAction;
  variant?: LifecycleDialogVariant;
  onConfirmed?: () => void;
  /** The element that receives focus when the dialog closes. Defaults to the dialog's own restore. */
  finalFocus?: RefObject<HTMLElement | null>;
}

function useArchiveConfirmation({
  chatroomId,
  isChild,
  onOpenChange,
  onConfirmed,
}: {
  chatroomId: Id<'chatroom_rooms'>;
  isChild: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirmed: (() => void) | undefined;
}) {
  const archiveChatroom = useSessionMutation(api.chatrooms.archive);
  const [isArchiving, setIsArchiving] = useState(false);
  const { feedback, error, clear } = useFeedback();

  const handleConfirm = useCallback(async () => {
    setIsArchiving(true);
    clear();
    try {
      await archiveChatroom({ chatroomId });
      onOpenChange(false);
      onConfirmed?.();
    } catch (failure) {
      error(
        describeError(failure, {
          fallback: isChild ? EPHEMERAL_ARCHIVE_CONFIRM.failed : CHATROOM_ARCHIVE_CONFIRM.failed,
        }).message
      );
    } finally {
      setIsArchiving(false);
    }
  }, [archiveChatroom, chatroomId, clear, error, isChild, onConfirmed, onOpenChange]);

  return { isArchiving, feedback, clear, handleConfirm };
}

function archiveDisabled(
  isArchiving: boolean,
  isChild: boolean,
  impacts: LifecycleImpacts
): boolean {
  return isArchiving || (!isChild && impacts === undefined);
}

function lifecycleImpactArgs(
  open: boolean,
  isChild: boolean,
  chatroomId: Id<'chatroom_rooms'>,
  action: LifecycleAction
) {
  return open && !isChild ? { chatroomId, action } : 'skip';
}

export const LifecycleConfirmDialog = memo(function LifecycleConfirmDialog({
  open,
  onOpenChange,
  chatroomId,
  action,
  variant = 'chatroom',
  onConfirmed,
  finalFocus,
}: LifecycleConfirmDialogProps) {
  const isChild = variant === 'ephemeral-child';
  const impacts = useSessionQuery(
    api.chatrooms.getLifecycleImpacts,
    lifecycleImpactArgs(open, isChild, chatroomId, action)
  );
  const { isArchiving, feedback, clear, handleConfirm } = useArchiveConfirmation({
    chatroomId,
    isChild,
    onOpenChange,
    onConfirmed,
  });
  const disabled = archiveDisabled(isArchiving, isChild, impacts);
  const copy = isChild ? EPHEMERAL_ARCHIVE_CONFIRM : CHATROOM_ARCHIVE_CONFIRM;

  // Clear a stale alert on any close, including a parent-driven close.
  useEffect(() => {
    // eslint-disable-next-line react-you-might-not-need-an-effect/no-pass-data-to-parent, react-you-might-not-need-an-effect/no-chain-state-updates, react-you-might-not-need-an-effect/no-derived-state -- intentional: closing the dialog resets its inline feedback state
    if (!open) clear();
  }, [open, clear]);

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent finalFocus={finalFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>{copy.title}</AlertDialogTitle>
          {isChild ? (
            <EphemeralArchiveDescription />
          ) : (
            <ChatroomArchiveDescription impacts={impacts} />
          )}
        </AlertDialogHeader>
        <InlineFeedback feedback={feedback} onDismiss={clear} data-testid="archive-error" />
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isArchiving}>{copy.cancelled}</AlertDialogCancel>
          <AlertDialogAction
            className="min-w-[7.5rem]"
            onClick={(e) => {
              e.preventDefault();
              // The dialog closes only after the mutation resolves, so the action
              // must not run the dialog's own close handler first.
              e.preventBaseUIHandler();
              void handleConfirm();
            }}
            disabled={disabled}
          >
            {isArchiving ? copy.busy : copy.confirm}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
});
