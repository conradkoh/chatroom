/**
 * Tests for the configuration inbox writer's stream position.
 *
 * Every inserted event takes the next per-machine `seq` in the same mutation,
 * so the daemon can apply events in one strict order.
 */
import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import {
  ensureWorkspaceAgentConfigInboxEvent,
  type WorkspaceAgentConfigInboxInput,
} from './write-workspace-agent-config-inbox-event';
import { api } from '../../../../convex/_generated/api';
import type { Id } from '../../../../convex/_generated/dataModel';
import { t } from '../../../../test.setup';

async function seedRoom(
  id: string
): Promise<{ chatroomId: Id<'chatroom_rooms'>; machineId: string }> {
  const sessionId = `${id}-session` as SessionId;
  const login = await t.mutation(api.auth.loginAnon, { sessionId });
  expect(login.success).toBe(true);
  const chatroomId = await t.mutation(api.chatrooms.create, {
    sessionId,
    teamStructureId: 'duo@1',
  });
  return { chatroomId, machineId: `${id}-machine` };
}

function input(
  chatroomId: Id<'chatroom_rooms'>,
  machineId: string,
  overrides: Partial<WorkspaceAgentConfigInboxInput> = {}
): WorkspaceAgentConfigInboxInput {
  return {
    machineId,
    chatroomId,
    role: 'builder',
    agentHarness: 'opencode-sdk',
    model: 'model-a',
    workingDir: '/repo/a',
    ...overrides,
  };
}

async function seqsForMachine(machineId: string): Promise<(number | undefined)[]> {
  const rows = await t.run((ctx) =>
    ctx.db
      .query('chatroomWorkspaceAgentConfigInbox')
      .withIndex('by_machine_seq', (q) => q.eq('machineId', machineId))
      .order('asc')
      .collect()
  );
  return rows.map((row) => row.seq);
}

describe('workspace agent config inbox sequence', () => {
  test('two writes in one mutation get distinct ascending seq values', async () => {
    const { chatroomId, machineId } = await seedRoom('config-seq-one-mutation');

    await t.run(async (ctx) => {
      await ensureWorkspaceAgentConfigInboxEvent(ctx, input(chatroomId, machineId));
      await ensureWorkspaceAgentConfigInboxEvent(
        ctx,
        input(chatroomId, machineId, { workingDir: '/repo/b' })
      );
    });

    expect(await seqsForMachine(machineId)).toEqual([1, 2]);
  });

  test('keeps the head moving across mutations and machines', async () => {
    const { chatroomId, machineId } = await seedRoom('config-seq-mutations');

    await t.run((ctx) => ensureWorkspaceAgentConfigInboxEvent(ctx, input(chatroomId, machineId)));
    await t.run((ctx) =>
      ensureWorkspaceAgentConfigInboxEvent(
        ctx,
        input(chatroomId, machineId, { workingDir: '/repo/b', model: 'model-b' })
      )
    );

    expect(await seqsForMachine(machineId)).toEqual([1, 2]);

    const other = await seedRoom('config-seq-mutations-other');
    await t.run((ctx) =>
      ensureWorkspaceAgentConfigInboxEvent(ctx, input(other.chatroomId, other.machineId))
    );
    expect(await seqsForMachine(other.machineId)).toEqual([1]);
  });

  test('a skipped redundant publish takes no seq', async () => {
    const { chatroomId, machineId } = await seedRoom('config-seq-skip');

    await t.run((ctx) => ensureWorkspaceAgentConfigInboxEvent(ctx, input(chatroomId, machineId)));
    await t.run((ctx) => ensureWorkspaceAgentConfigInboxEvent(ctx, input(chatroomId, machineId)));
    await t.run((ctx) =>
      ensureWorkspaceAgentConfigInboxEvent(ctx, input(chatroomId, machineId, { model: 'model-b' }))
    );

    expect(await seqsForMachine(machineId)).toEqual([1, 2]);
  });
});
