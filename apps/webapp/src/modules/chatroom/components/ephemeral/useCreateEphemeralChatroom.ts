'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useCallback, useRef } from 'react';

import { CREATE_FAILED_COPY } from './ephemeralCopy';

/** The create args the palette click sends. */
export interface CreateEphemeralChatroomArgs {
  parentChatroomId: Id<'chatroom_rooms'>;
  idempotencyKey: string;
}

interface UseCreateEphemeralChatroomInput {
  parentChatroomId: Id<'chatroom_rooms'>;
  /** The session mutation; injected so the guard can be tested without Convex. */
  create: (args: CreateEphemeralChatroomArgs) => Promise<unknown>;
  /** Receives the one failure sentence; the dashboard reports it in place. */
  reportFailure: (message: string) => void;
  /** Defaults to a fresh UUID per attempt. */
  newIdempotencyKey?: () => string;
}

function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

/**
 * One palette click creates one ephemeral chatroom.
 *
 * A call made while a create is pending is dropped, so a double click never
 * sends two start requests. Each attempt sends a fresh idempotency key, and a
 * rejection reports one error sentence without closing the dashboard context.
 */
export function useCreateEphemeralChatroom({
  parentChatroomId,
  create,
  reportFailure,
  newIdempotencyKey: makeKey = newIdempotencyKey,
}: UseCreateEphemeralChatroomInput): () => Promise<void> {
  const pending = useRef(false);

  return useCallback(async () => {
    if (pending.current) return;
    pending.current = true;
    try {
      await create({ parentChatroomId, idempotencyKey: makeKey() });
    } catch {
      reportFailure(CREATE_FAILED_COPY);
    } finally {
      pending.current = false;
    }
  }, [create, makeKey, parentChatroomId, reportFailure]);
}
