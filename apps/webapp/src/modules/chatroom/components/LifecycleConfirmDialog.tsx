'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import type { FunctionReturnType } from 'convex/server';
import { useSessionMutation, useSessionQuery } from 'convex-helpers/react/sessions';
import { memo, useCallback, useEffect, useState, type RefObject } from 'react';

import { CHATROOM_MENU } from './chatroomMenuCopy';
import { EPHEMERAL_COMPLETE_CONFIRM } from './ephemeral/ephemeralCopy';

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

/** The completion action the webapp sends. The backend also accepts the deprecated `archive`. */
export type LifecycleAction = 'complete';

/**
 * `chatroom` is the main-room dialog. `ephemeral-child` names the machine and
 * copied-workspace removal and keeps the completed child under its parent.
 */
export type LifecycleDialogVariant = 'chatroom' | 'ephemeral-child';

const CHATROOM_COMPLETE_CONFIRM = {
  title: 'Mark this chat as complete?',
  cancelled: 'Cancel',
  confirm: CHATROOM_MENU.complete,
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

/** The main-room completion copy, including its impacts read. */
function ChatroomCompleteDescription({ impacts }: { impacts: LifecycleImpacts }) {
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
function EphemeralCompleteDescription() {
  return (
    <AlertDialogDescription render={<div className="space-y-2 text-left" />}>
      <p>The following applies to this chatroom:</p>
      <ul className="list-disc space-y-1 pl-5">
        {EPHEMERAL_COMPLETE_CONFIRM.facts.map((fact) => (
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

function useCompleteConfirmation({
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
  const completeChatroom = useSessionMutation(api.chatrooms.complete);
  const [isCompleting, setIsCompleting] = useState(false);
  const { feedback, error, clear } = useFeedback();

  const handleConfirm = useCallback(async () => {
    setIsCompleting(true);
    clear();
    try {
      await completeChatroom({ chatroomId });
      onOpenChange(false);
      onConfirmed?.();
    } catch (failure) {
      error(
        describeError(failure, {
          fallback: isChild ? EPHEMERAL_COMPLETE_CONFIRM.failed : CHATROOM_COMPLETE_CONFIRM.failed,
        }).message
      );
    } finally {
      setIsCompleting(false);
    }
  }, [completeChatroom, chatroomId, clear, error, isChild, onConfirmed, onOpenChange]);

  return { isCompleting, feedback, clear, handleConfirm };
}

function completeDisabled(
  isCompleting: boolean,
  isChild: boolean,
  impacts: LifecycleImpacts
): boolean {
  return isCompleting || (!isChild && impacts === undefined);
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
  const { isCompleting, feedback, clear, handleConfirm } = useCompleteConfirmation({
    chatroomId,
    isChild,
    onOpenChange,
    onConfirmed,
  });
  const disabled = completeDisabled(isCompleting, isChild, impacts);
  const copy = isChild ? EPHEMERAL_COMPLETE_CONFIRM : CHATROOM_COMPLETE_CONFIRM;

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
            <EphemeralCompleteDescription />
          ) : (
            <ChatroomCompleteDescription impacts={impacts} />
          )}
        </AlertDialogHeader>
        <InlineFeedback feedback={feedback} onDismiss={clear} data-testid="complete-error" />
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isCompleting}>{copy.cancelled}</AlertDialogCancel>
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
            {isCompleting ? copy.busy : copy.confirm}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
});
