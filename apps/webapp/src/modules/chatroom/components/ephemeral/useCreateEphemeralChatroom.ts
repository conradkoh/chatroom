'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import type { SelectableTeamPresetId } from '@workspace/shared/domain/team-kind';
import { useCallback, useRef } from 'react';

/** The create args the palette click sends. */
export interface CreateEphemeralChatroomArgs {
  parentChatroomId: Id<'chatroom_rooms'>;
  idempotencyKey: string;
  /** The child's first user message. Absent means no first message. */
  firstMessage?: string;
  attachedCodeSketchDraftIds?: Id<'chatroom_codesketchDrafts'>[];
  /** A selectable team preset id. Omit to inherit the parent active team. */
  teamPresetId?: SelectableTeamPresetId;
  /** Omit to inherit the parent selection; `'none'` writes no selection; an id selects one preset. */
  agentModelPresetId?: 'none' | Id<'chatroom_agentModelPresets'>;
}

/** One create attempt's optional input. Absent keys send nothing. */
export interface CreateEphemeralChatroomCall {
  firstMessage?: string;
  attachedCodeSketchDraftIds?: Id<'chatroom_codesketchDrafts'>[];
  teamPresetId?: SelectableTeamPresetId;
  agentModelPresetId?: 'none' | Id<'chatroom_agentModelPresets'>;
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
 * `created` carries the new child id. `failed` carries the thrown error.
 * `dropped` means a second call arrived while one was pending.
 */
export type CreateEphemeralChatroomOutcome =
  | { status: 'created'; chatroomId: Id<'chatroom_rooms'> }
  | { status: 'failed'; error: unknown }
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
 * One dialog submit creates one ephemeral chatroom.
 *
 * A call made while a create is pending is dropped, so a double click never
 * sends two start requests. Each attempt sends a fresh idempotency key, and a
 * rejection reports `failed` with the error so the dialog keeps its input and
 * can map the field failure.
 */
export function useCreateEphemeralChatroom({
  parentChatroomId,
  create,
  newIdempotencyKey: makeKey = newIdempotencyKey,
}: UseCreateEphemeralChatroomInput): (
  call?: CreateEphemeralChatroomCall
) => Promise<CreateEphemeralChatroomOutcome> {
  const pending = useRef(false);

  return useCallback(
    // fallow-ignore-next-line complexity
    async (call = {}) => {
      if (pending.current) return { status: 'dropped' };
      pending.current = true;
      try {
        const { firstMessage, attachedCodeSketchDraftIds, teamPresetId, agentModelPresetId } = call;
        const { chatroomId } = await create({
          parentChatroomId,
          idempotencyKey: makeKey(),
          ...(firstMessage === undefined ? {} : { firstMessage }),
          ...(attachedCodeSketchDraftIds?.length ? { attachedCodeSketchDraftIds } : {}),
          ...(teamPresetId === undefined ? {} : { teamPresetId }),
          ...(agentModelPresetId === undefined ? {} : { agentModelPresetId }),
        });
        return { status: 'created', chatroomId };
      } catch (error) {
        return { status: 'failed', error };
      } finally {
        pending.current = false;
      }
    },
    [create, makeKey, parentChatroomId]
  );
}
