'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useSessionMutation } from 'convex-helpers/react/sessions';
import { useCallback, useRef, useState } from 'react';

import { CHATROOM_MARK_AS_CURRENT_FEEDBACK } from '../chatroomMenuCopy';

import type { Feedback } from '@/components/inline-feedback';
import { useFeedback } from '@/hooks/useFeedback';
import { describeError } from '@/lib/errors';

/**
 * Outcome of one mark-as-current attempt. `already-in-progress` is separate from
 * `failed`: the caller keeps the menu open for the former and closes it for the latter.
 */
export type MarkAsCurrentOutcome = 'restored' | 'failed' | 'already-in-progress';

export interface UseMarkAsCurrentResult {
  pending: boolean;
  feedback: Feedback | null;
  clearFeedback: () => void;
  markAsCurrent: () => Promise<MarkAsCurrentOutcome>;
}

/**
 * Owns one listing Mark as Current write: the mutation, the pending flag, and
 * the inline failure slot. A concurrent call resolves `already-in-progress`
 * without a new write, so a second activation cannot start a second status change.
 */
export function useMarkAsCurrent(chatroomId: string): UseMarkAsCurrentResult {
  const markCurrent = useSessionMutation(api.chatrooms.updateStatus);
  const pendingRef = useRef(false);
  const [pending, setPending] = useState(false);
  const { feedback, error, clear } = useFeedback();

  const markAsCurrent = useCallback(async (): Promise<MarkAsCurrentOutcome> => {
    if (pendingRef.current) return 'already-in-progress';
    pendingRef.current = true;
    setPending(true);
    clear();
    try {
      // The listing model types `_id` as string; the mutation needs the branded id.
      await markCurrent({
        chatroomId: chatroomId as Id<'chatroom_rooms'>,
        status: 'active',
      });
      return 'restored';
    } catch (failure) {
      error(
        describeError(failure, {
          fallback: CHATROOM_MARK_AS_CURRENT_FEEDBACK.failed,
        }).message
      );
      return 'failed';
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }, [markCurrent, chatroomId, clear, error]);

  return { pending, feedback, clearFeedback: clear, markAsCurrent };
}
