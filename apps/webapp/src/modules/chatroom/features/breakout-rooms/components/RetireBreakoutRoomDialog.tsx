'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useEffect, useRef, useState } from 'react';

import { useBreakoutRoomActions } from '../hooks/useBreakoutRoomActions';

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

const RETIRE_DESCRIPTION =
  "Running agents in this room stop, and its container stops. The room becomes read-only. Its conversation and workspace files are kept. Retired rooms can't be reopened in this version.";

export interface RetireBreakoutRoomDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  room: { chatroomId: string; name: string } | null;
  onRetired: () => void;
}

/**
 * The one retire confirmation, opened from a row's Room actions menu (and, later, the room
 * header). Initial focus is Cancel; a failure keeps the dialog open with inline copy.
 */
export function RetireBreakoutRoomDialog({
  open,
  onOpenChange,
  room,
  onRetired,
}: RetireBreakoutRoomDialogProps) {
  const { retireRoom } = useBreakoutRoomActions();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [retiring, setRetiring] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setRetiring(false);
      setError(null);
    }
  }, [open]);

  const handleConfirm = async () => {
    if (!room || retiring) return;
    setRetiring(true);
    setError(null);
    try {
      await retireRoom(room.chatroomId as Id<'chatroom_rooms'>);
      onOpenChange(false);
      onRetired();
    } catch {
      setError('Could not retire this room. Try again.');
    } finally {
      setRetiring(false);
    }
  };

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      {room ? (
        <AlertDialogContent data-testid="retire-breakout-room-dialog" initialFocus={cancelRef}>
          <AlertDialogHeader>
            <AlertDialogTitle>{`Retire “${room.name}”?`}</AlertDialogTitle>
            <AlertDialogDescription>{RETIRE_DESCRIPTION}</AlertDialogDescription>
          </AlertDialogHeader>
          {error ? (
            <p
              role="alert"
              data-testid="retire-breakout-room-error"
              className="text-xs text-chatroom-status-error"
            >
              {error}
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel ref={cancelRef} disabled={retiring}>
              Keep room
            </AlertDialogCancel>
            <AlertDialogAction
              data-testid="retire-breakout-room-confirm"
              disabled={retiring}
              onClick={(event) => {
                event.preventDefault();
                event.preventBaseUIHandler();
                void handleConfirm();
              }}
            >
              {retiring ? 'Retiring…' : 'Retire room'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      ) : null}
    </AlertDialog>
  );
}
