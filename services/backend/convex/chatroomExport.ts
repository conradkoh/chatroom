/**
 * Chatroom export — Convex queries.
 *
 * Three thin, read-only queries over `export-read.ts` and `export-list.ts`. Auth
 * runs first, so an unauthenticated or non-owner call fails before any table is
 * read. The build and the consistency checks live outside Convex (the CLI and
 * convex-test call these queries through the export port), so one call reads at
 * most one page. A breakout room itself is refused by `getStamp` and `readPage`; only its parent
 * can be exported.
 */

import { ConvexError, v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import { BACKEND_ERROR_CODES, type BackendError } from '../config/errorCodes';
import type { Doc } from './_generated/dataModel';
import { query } from './_generated/server';
import { requireChatroomAccess } from './auth/chatroomAccess';
import { validateSession } from './auth/sessionValidation';
import { listExportableChatroomsForMachine } from '../src/domain/usecase/chatroom-transfer/export-list';
import {
  readExportPage,
  readExportStamp,
} from '../src/domain/usecase/chatroom-transfer/export-read';

/** Breakout rooms are not exportable in PR 1; only their parent can be exported. */
function assertExportableChatroom(chatroom: Doc<'chatroom_rooms'>): void {
  if (chatroom.breakoutParentId === undefined) return;
  throw new ConvexError<BackendError>({
    code: BACKEND_ERROR_CODES.BREAKOUT_ROOM_EXPORT_UNSUPPORTED,
    message: 'Breakout rooms are not included in exports yet; export the parent chatroom instead.',
  });
}

const exportCategoryValidator = v.union(
  v.literal('room'),
  v.literal('workspaces'),
  v.literal('agentConfigs'),
  v.literal('messages'),
  v.literal('messageQueue'),
  v.literal('tasks'),
  v.literal('backlog'),
  v.literal('artifacts'),
  v.literal('contexts'),
  v.literal('scheduledPrompts'),
  v.literal('savedCommands'),
  v.literal('skillCustomizations')
);

/** The consistency stamp the driver compares before and after paging. */
export const getStamp = query({
  args: { ...SessionIdArg, chatroomId: v.id('chatroom_rooms') },
  handler: async (ctx, a) => {
    const { chatroom } = await requireChatroomAccess(ctx, a.sessionId, a.chatroomId);
    assertExportableChatroom(chatroom);
    return readExportStamp(ctx, a.chatroomId);
  },
});

/** One page of one category; the driver advances by cursor. */
export const readPage = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    category: exportCategoryValidator,
    cursor: v.union(v.string(), v.null()),
  },
  handler: async (ctx, a) => {
    const { chatroom } = await requireChatroomAccess(ctx, a.sessionId, a.chatroomId);
    assertExportableChatroom(chatroom);
    return readExportPage(ctx, {
      chatroomId: a.chatroomId,
      category: a.category,
      cursor: a.cursor,
    });
  },
});

/** The caller's own chatrooms with an active workspace on `machineId`; the set `chatroom export` walks. */
export const listForMachine = query({
  args: { ...SessionIdArg, machineId: v.string() },
  handler: async (ctx, a) => {
    // Fail closed before any table read. The owner filter is the authorization.
    const session = await validateSession(ctx, a.sessionId);
    if (!session.ok) {
      throw new ConvexError({
        code: 'AUTH_FAILED',
        message: `Authentication failed: ${session.reason}`,
      });
    }
    return listExportableChatroomsForMachine(ctx, {
      userId: session.userId,
      machineId: a.machineId,
    });
  },
});
