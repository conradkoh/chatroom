// fallow-ignore-file unused-file
// Wired into the timeline in the following commits.
'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useConvex } from 'convex/react';
import { useSessionId } from 'convex-helpers/react/sessions';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

const EMPTY: ReadonlySet<string> = new Set();

/** The backend rejects more than eight unique ids per availability call. */
export const BATCH_SIZE = 8;
/** A rejected batch is silent; one explicit re-ask is allowed. */
export const MAX_ATTEMPTS = 2;

type AvailabilityStatus = 'queued' | 'delivered' | 'absent' | 'failed';

export interface PromptAvailabilityValue {
  /** Confirmed-delivery message ids, for the lifetime of this provider. */
  deliveredIds: ReadonlySet<string>;
  /** Enqueue ids for a metadata lookup; resolved ids are never re-requested. */
  requestDeliveredCheck: (messageIds: readonly string[]) => void;
}

const PromptAvailabilityContext = createContext<PromptAvailabilityValue>({
  deliveredIds: EMPTY,
  requestDeliveredCheck: () => undefined,
});

export function usePromptAvailability(): PromptAvailabilityValue {
  return useContext(PromptAvailabilityContext);
}

export interface PromptAvailabilityProviderProps {
  chatroomId: string;
  children: ReactNode;
}

/**
 * Confirms which rows a prompt record may be read for. This is the only Convex
 * access behind the timeline affordance: ids in, ids out, and every failure is a
 * silent miss (no control, no error text, no retry loop). Prompt text is never
 * part of this request (prd R8); `getRecord` owns that and runs only while a
 * record is open.
 */
// fallow-ignore-next-line complexity
export function PromptAvailabilityProvider({
  chatroomId,
  children,
}: PromptAvailabilityProviderProps) {
  const convex = useConvex();
  const [sessionId] = useSessionId();
  const [deliveredIds, setDeliveredIds] = useState<ReadonlySet<string>>(EMPTY);
  const [pendingTick, setPendingTick] = useState(0);
  const statusRef = useRef(new Map<string, AvailabilityStatus>());
  const attemptsRef = useRef(new Map<string, number>());
  const queueRef = useRef<string[]>([]);
  const pumpingRef = useRef(false);
  const [roomId, setRoomId] = useState(chatroomId);

  // A different room is a different question: forget every answer and queued id
  // before the next render, so the child effects that re-ask run against empty
  // state. A passive effect would clear after those children had already asked.
  if (roomId !== chatroomId) {
    statusRef.current.clear();
    attemptsRef.current.clear();
    queueRef.current = [];
    setRoomId(chatroomId);
    setDeliveredIds(EMPTY);
  }

  // fallow-ignore-next-line complexity
  const requestDeliveredCheck = useCallback((messageIds: readonly string[]) => {
    let enqueued = false;
    for (const messageId of messageIds) {
      const status = statusRef.current.get(messageId);
      if (status === 'queued' || status === 'delivered' || status === 'absent') continue;
      if (status === 'failed' && (attemptsRef.current.get(messageId) ?? 0) >= MAX_ATTEMPTS)
        continue;
      statusRef.current.set(messageId, 'queued');
      queueRef.current.push(messageId);
      enqueued = true;
    }
    if (enqueued) setPendingTick((tick) => tick + 1);
  }, []);

  // fallow-ignore-next-line complexity
  const pump = useCallback(async () => {
    if (pumpingRef.current || !sessionId) return;
    pumpingRef.current = true;
    try {
      while (queueRef.current.length > 0) {
        const batch = queueRef.current.splice(0, BATCH_SIZE);
        try {
          const result = await convex.query(api.promptRecords.listDeliveredMessageIds, {
            sessionId,
            chatroomId: chatroomId as Id<'chatroom_rooms'>,
            messageIds: batch as Id<'chatroom_messages'>[],
          });
          const delivered = new Set<string>(result.messageIds);
          for (const messageId of batch) {
            statusRef.current.set(messageId, delivered.has(messageId) ? 'delivered' : 'absent');
          }
          // Only a growing set re-renders the subtree; an all-absent batch changes nothing.
          if (delivered.size > 0) {
            setDeliveredIds((previous) => new Set([...previous, ...delivered]));
          }
        } catch {
          // Silent miss: no control, no message, no retry loop. Prompt text is never involved.
          for (const messageId of batch) {
            statusRef.current.set(messageId, 'failed');
            attemptsRef.current.set(messageId, (attemptsRef.current.get(messageId) ?? 0) + 1);
          }
        }
      }
    } finally {
      pumpingRef.current = false;
    }
  }, [convex, chatroomId, sessionId]);

  useEffect(() => {
    void pump();
  }, [pump, pendingTick]);

  const value = useMemo(
    () => ({ deliveredIds, requestDeliveredCheck }),
    [deliveredIds, requestDeliveredCheck]
  );

  return (
    <PromptAvailabilityContext.Provider value={value}>
      {children}
    </PromptAvailabilityContext.Provider>
  );
}
