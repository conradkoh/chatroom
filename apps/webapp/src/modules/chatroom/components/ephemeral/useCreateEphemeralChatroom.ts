'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useCallback, useRef } from 'react';

/** The create args the palette click sends. */
export interface CreateEphemeralChatroomArgs {
  parentChatroomId: Id<'chatroom_rooms'>;
  idempotencyKey: string;
  /** The child's first user message. Absent means no first message. */
  firstMessage?: string;
  attachedCodeSketchDraftIds?: Id<'chatroom_codesketchDrafts'>[];
}

/**
 * What the create call resolves with: the new child's id.
 *
 * The backend result also carries `startRequestId`. The hook needs only the id,
 * so this port keeps the narrower shape.
 */
export interface CreateEphemeralChatroomResponse {
  chatroomId: Id<'chatroom_rooms'>;
}

/**
 * `created` carries the new child id. `dropped` means a second call arrived
 * while one was pending.
 */
export type CreateEphemeralChatroomOutcome =
  | { status: 'created'; chatroomId: Id<'chatroom_rooms'> }
  | { status: 'failed' }
  | { status: 'dropped' };

interface UseCreateEphemeralChatroomInput {
  parentChatroomId: Id<'chatroom_rooms'>;
  /** The session mutation; injected so the guard can be tested without Convex. */
  create: (args: CreateEphemeralChatroomArgs) => Promise<CreateEphemeralChatroomResponse>;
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
 * rejection reports `failed` so the dialog keeps its input for a retry.
 */
export function useCreateEphemeralChatroom({
  parentChatroomId,
  create,
  newIdempotencyKey: makeKey = newIdempotencyKey,
}: UseCreateEphemeralChatroomInput): (
  firstMessage?: string,
  attachedCodeSketchDraftIds?: Id<'chatroom_codesketchDrafts'>[]
) => Promise<CreateEphemeralChatroomOutcome> {
  const pending = useRef(false);

  return useCallback(
    // fallow-ignore-next-line complexity
    async (firstMessage, attachedCodeSketchDraftIds) => {
      if (pending.current) return { status: 'dropped' };
      pending.current = true;
      try {
        const { chatroomId } = await create({
          parentChatroomId,
          idempotencyKey: makeKey(),
          ...(firstMessage === undefined ? {} : { firstMessage }),
          ...(attachedCodeSketchDraftIds?.length ? { attachedCodeSketchDraftIds } : {}),
        });
        return { status: 'created', chatroomId };
      } catch {
        return { status: 'failed' };
      } finally {
        pending.current = false;
      }
    },
    [create, makeKey, parentChatroomId]
  );
}
