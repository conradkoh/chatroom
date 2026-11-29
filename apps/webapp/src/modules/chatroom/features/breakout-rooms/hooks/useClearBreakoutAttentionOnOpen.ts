'use client';

// Nothing imports this package until UI-2 composes it (see the breakout rooms UI-1 brief).
// fallow-ignore-file unused-file

/**
 * Clears the parent's breakout review indicator when the user opens a room.
 *
 * Runs once per chatroom mount (a ref guards Strict Mode double-invocation and re-renders),
 * never for a main room (`context === null`) and never for a retired room. Failures are
 * swallowed: a missed clear must never surface as UI.
 */
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useEffect, useRef } from 'react';

import { useBreakoutRoomActions } from './useBreakoutRoomActions';
import type { BreakoutRoomContext } from '../lib/breakoutCopy';

export function useClearBreakoutAttentionOnOpen(
  chatroomId: Id<'chatroom_rooms'>,
  context: BreakoutRoomContext | null | undefined
): void {
  const { markSeen } = useBreakoutRoomActions();
  const clearedForRef = useRef<string | null>(null);
  const isRoom = context !== null && context !== undefined;
  const isReadOnly = context?.isReadOnly ?? false;

  useEffect(() => {
    if (!isRoom || isReadOnly) return;
    if (clearedForRef.current === chatroomId) return;
    clearedForRef.current = chatroomId;
    void markSeen(chatroomId).catch(() => undefined);
  }, [chatroomId, isRoom, isReadOnly, markSeen]);
}
