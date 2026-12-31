'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useSessionMutation } from 'convex-helpers/react/sessions';
import type React from 'react';
import { useCallback, useRef, useState } from 'react';

import { CHATROOM_MARK_AS_CURRENT_FEEDBACK } from '../chatroomMenuCopy';

import type { Feedback } from '@/components/inline-feedback';
import { useFeedback } from '@/hooks/useFeedback';
import { describeError } from '@/lib/errors';

export interface UseMarkAsCurrentResult {
  pending: boolean;
  feedback: Feedback | null;
  clearFeedback: () => void;
  markAsCurrent: (e: React.MouseEvent) => Promise<boolean>;
}

/**
 * Owns one listing Mark as Current write: the mutation, the pending flag, and
 * the inline failure slot. A concurrent call returns `false` without a new
 * write, so a second activation cannot start a second status change.
 */
export function useMarkAsCurrent(chatroomId: string): UseMarkAsCurrentResult {
  const markCurrent = useSessionMutation(api.chatrooms.updateStatus);
  const pendingRef = useRef(false);
  const [pending, setPending] = useState(false);
  const { feedback, error, clear } = useFeedback();

  const markAsCurrent = useCallback(
    async (e: React.MouseEvent): Promise<boolean> => {
      e.stopPropagation();
      if (pendingRef.current) return false;
      pendingRef.current = true;
      setPending(true);
      clear();
      try {
        await markCurrent({
          chatroomId: chatroomId as Id<'chatroom_rooms'>,
          status: 'active',
        });
        return true;
      } catch (failure) {
        error(
          describeError(failure, {
            fallback: CHATROOM_MARK_AS_CURRENT_FEEDBACK.failed,
          }).message
        );
        return false;
      } finally {
        pendingRef.current = false;
        setPending(false);
      }
    },
    [markCurrent, chatroomId, clear, error]
  );

  return { pending, feedback, clearFeedback: clear, markAsCurrent };
}
