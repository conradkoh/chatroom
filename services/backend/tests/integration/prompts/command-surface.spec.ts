/**
 * Command surface at the Convex boundary: a main room renders `chatroom`, and a
 * breakout room of the same owner renders `chatroom breakout`, from the same
 * prompt modules. Real test DB (`test.setup.ts`).
 */

import { describe, expect, test } from 'vitest';

import { api } from '../../../convex/_generated/api';
import type { Id } from '../../../convex/_generated/dataModel';
import { insertChatroomWithTeam } from '../../../src/domain/usecase/chatroom/create-chatroom';
import { t } from '../../../test.setup';
import { createDuoTeamChatroom, createTestSession } from '../../helpers/integration';

const LOCAL_CONVEX_URL = 'http://127.0.0.1:3210';

/** A command invocation that names a registered group but lacks the breakout token. */
const MAIN_TOKEN_COMMAND = /(?<!breakout )chatroom (?:handoff|notify-user|get-next-task)\b/;

describe('messages.getInitPrompt — command surface', () => {
  test('main room renders `chatroom`, breakout room renders `chatroom breakout`', async () => {
    const { sessionId } = await createTestSession('command-surface-session');
    const parentChatroomId = await createDuoTeamChatroom(sessionId);
    const parent = await t.run((ctx) => ctx.db.get('chatroom_rooms', parentChatroomId));
    if (!parent) throw new Error('parent chatroom missing');

    const breakoutChatroomId: Id<'chatroom_rooms'> = await t.run((ctx) =>
      insertChatroomWithTeam(ctx, {
        ownerId: parent.ownerId,
        teamStructureId: 'trio',
        name: 'Breakout surface',
        breakoutParentId: parentChatroomId,
      })
    );

    const main = await t.query(api.messages.getInitPrompt, {
      sessionId,
      chatroomId: parentChatroomId,
      role: 'planner',
      convexUrl: LOCAL_CONVEX_URL,
    });
    const breakout = await t.query(api.messages.getInitPrompt, {
      sessionId,
      chatroomId: breakoutChatroomId,
      role: 'coordinator',
      convexUrl: LOCAL_CONVEX_URL,
    });

    // The main room keeps the local env prefix on its real commands.
    expect(main.rolePrompt).toContain(`CHATROOM_CONVEX_URL=${LOCAL_CONVEX_URL} chatroom handoff`);
    expect(main.rolePrompt).not.toContain('chatroom breakout');
    expect(main.rolePrompt).toMatch(MAIN_TOKEN_COMMAND);

    // The breakout room runs inside a container that already carries the Convex URL.
    expect(breakout.rolePrompt).toContain('chatroom breakout handoff');
    expect(breakout.rolePrompt).not.toContain('CHATROOM_CONVEX_URL=');
    expect(breakout.rolePrompt).not.toMatch(MAIN_TOKEN_COMMAND);
  });
});
