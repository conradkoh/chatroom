'use client';

// Nothing imports this package until UI-2 composes it (see the breakout rooms UI-1 brief).
// fallow-ignore-file unused-file unused-export

/**
 * Breakout rooms write hooks. Thin wrappers over the four user mutations, typed so the
 * dialogs and rows never import `api` themselves. Errors are rethrown unchanged; callers
 * map them with `breakoutErrorCode` + `createErrorCopy` / `restartErrorCopy`.
 */
import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useSessionMutation } from 'convex-helpers/react/sessions';
import { useCallback } from 'react';

export interface CreateBreakoutRoomArgs {
  parentChatroomId: Id<'chatroom_rooms'>;
  clientRequestId: string;
  name?: string;
  teamStructureId?: string;
}

export interface BreakoutRoomActions {
  createRoom(args: CreateBreakoutRoomArgs): Promise<{ chatroomId: Id<'chatroom_rooms'> }>;
  retireRoom(chatroomId: Id<'chatroom_rooms'>): Promise<void>;
  restartRoom(chatroomId: Id<'chatroom_rooms'>): Promise<void>;
  markSeen(chatroomId: Id<'chatroom_rooms'>): Promise<void>;
}

export function useBreakoutRoomActions(): BreakoutRoomActions {
  const create = useSessionMutation(api.breakoutRooms.createBreakoutRoom);
  const retire = useSessionMutation(api.breakoutRooms.updateBreakoutRoomRetire);
  const restart = useSessionMutation(api.breakoutRooms.updateBreakoutRoomRestart);
  const markSeenMutation = useSessionMutation(api.breakoutRooms.updateBreakoutAttentionSeen);

  const createRoom = useCallback(
    async (args: CreateBreakoutRoomArgs) => {
      const result = await create(args);
      return { chatroomId: result.chatroomId };
    },
    [create]
  );

  const retireRoom = useCallback(
    async (chatroomId: Id<'chatroom_rooms'>) => {
      await retire({ chatroomId });
    },
    [retire]
  );

  const restartRoom = useCallback(
    async (chatroomId: Id<'chatroom_rooms'>) => {
      await restart({ chatroomId });
    },
    [restart]
  );

  const markSeen = useCallback(
    async (chatroomId: Id<'chatroom_rooms'>) => {
      await markSeenMutation({ chatroomId });
    },
    [markSeenMutation]
  );

  return { createRoom, retireRoom, restartRoom, markSeen };
}
