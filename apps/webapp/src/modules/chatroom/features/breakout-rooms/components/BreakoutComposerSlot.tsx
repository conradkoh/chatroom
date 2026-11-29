'use client';

import type { ReactNode } from 'react';

import { BreakoutComposerNotice } from './BreakoutComposerNotice';
import type { BreakoutCannotSendReason, BreakoutRoomContext } from '../lib/breakoutCopy';

/**
 * The reason this room cannot accept messages, or `null` when the normal composer must render.
 * One function so the messages view and the explorer split view can never disagree.
 */
export function breakoutComposerNoticeReason(
  context: BreakoutRoomContext | null | undefined
): BreakoutCannotSendReason | null {
  if (!context || context.canSend) return null;
  return context.cannotSendReason ?? null;
}

export interface BreakoutComposerSlotProps {
  context: BreakoutRoomContext | null | undefined;
  /** The normal composer; rendered only while this chatroom can send. */
  children?: ReactNode;
}

/** In a room that cannot send, replaces the composer with the exact notice; the feed stays. */
export function BreakoutComposerSlot({ context, children }: BreakoutComposerSlotProps) {
  const reason = breakoutComposerNoticeReason(context);
  if (!reason) return <>{children}</>;
  return <BreakoutComposerNotice reason={reason} machineName={null} />;
}
