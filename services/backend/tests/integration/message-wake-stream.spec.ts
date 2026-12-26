/**
 * Message wake end-to-end: user message → `agent_wake` stream entry → daemon
 * start → projection.
 *
 * The backend half appends one ordered `agent_wake` action for the room's
 * configured team roles on the routing machine. The daemon half is proved by
 * `wake-agent-command.test.ts`; this flow carries the entry across the stream
 * and then applies the daemon's start observation to the projection.
 */

import { describe, expect, test, vi } from 'vitest';

import { api } from '../../convex/_generated/api';
import { t } from '../../test.setup';
import {
  createDuoTeamChatroom,
  createTestSession,
  registerMachineWithDaemon,
} from '../helpers/integration';
import { TEST_MODEL_OPENCODE } from '../helpers/test-models';

async function seed(id: string) {
  const { sessionId } = await createTestSession(`message-wake-stream-${id}`);
  const chatroomId = await createDuoTeamChatroom(sessionId);
  const machineId = `message-wake-stream-${id}-machine`;
  await registerMachineWithDaemon(sessionId, machineId);
  const workspaceId = await t.mutation(api.workspaces.registerWorkspace, {
    sessionId,
    chatroomId,
    machineId,
    workingDir: '/repo/wake',
    hostname: 'test-host',
    registeredBy: 'planner',
  });
  await t.mutation(api.workspaces.setPrimaryWorkspaceForChatroom, {
    sessionId,
    chatroomId,
    workspaceId,
  });
  await t.mutation(api.agents.saveConfig, {
    sessionId,
    chatroomId,
    workspaceId,
    role: 'planner',
    machineId,
    agentHarness: 'opencode-sdk',
    model: TEST_MODEL_OPENCODE,
    workingDir: '/repo/wake',
  });
  return { sessionId, chatroomId, machineId, workspaceId };
}

describe('message wake stream flow', () => {
  test('a user message appends one agent_wake entry, the cursor clears it, and the daemon start projects', async () => {
    vi.useFakeTimers();
    try {
      const { sessionId, chatroomId, machineId, workspaceId } = await seed('flow');

      await t.mutation(api.messages.sendMessage, {
        sessionId,
        chatroomId,
        senderRole: 'user',
        content: 'wake the team',
        type: 'message',
      });
      await t.finishAllScheduledFunctions(() => vi.runAllTimers());

      const head = await t.query(api.daemon.machineActionStream.getHead, {
        sessionId,
        machineId,
      });
      const page = await t.query(api.daemon.machineActionStream.listAfterSeq, {
        sessionId,
        machineId,
        afterSeq: 0,
        limit: 50,
      });
      const wakeEntries = page.entries.filter(
        (entry) => entry.kind === 'agent_command' && entry.command.type === 'agent_wake'
      );
      expect(wakeEntries).toHaveLength(1);
      const [wake] = wakeEntries;
      if (wake?.kind !== 'agent_command' || wake.command.type !== 'agent_wake') {
        throw new Error('expected an agent_wake stream entry');
      }
      expect(wake.command).toMatchObject({
        chatroomId,
        workspaceId,
        workingDir: '/repo/wake',
      });
      expect(wake.command.roles).toContain('planner');
      expect(wake.seq).toBeGreaterThan(0);

      // Acknowledging the cursor deletes the ordinary numbered wake row.
      await t.mutation(api.daemon.machineActionStream.acknowledge, {
        sessionId,
        machineId,
        streamId: head.streamId,
        appliedSeq: head.seq,
      });
      const afterAck = await t.run((ctx) =>
        ctx.db
          .query('chatroom_machineCommandInbox')
          .withIndex('by_machine_seq', (q) => q.eq('machineId', machineId))
          .collect()
      );
      expect(afterAck.filter((row) => row.command.type === 'agent_wake')).toHaveLength(0);

      // The daemon starts the role and projects the start observation.
      const projected = await t.mutation(api.machines.projectAgentLifecycleFact, {
        sessionId,
        machineId,
        fact: {
          kind: 'status',
          chatroomId,
          role: 'planner',
          status: 'starting',
          revisionKey: 'status:start-1',
          emittedAt: 100,
        },
      });
      expect(projected.success).toBe(true);
      const row = await t.run((ctx) =>
        ctx.db
          .query('chatroom_agentRoleStatusReadModel')
          .withIndex('by_chatroom_role', (q) =>
            q.eq('chatroomId', chatroomId).eq('role', 'planner')
          )
          .first()
      );
      expect(row?.status).toBe('starting');
      expect(row?.machineId).toBe(machineId);
    } finally {
      vi.useRealTimers();
    }
  });

  test('a team-switch stop barrier refuses a message wake until it completes', async () => {
    vi.useFakeTimers();
    try {
      const { sessionId, chatroomId, machineId } = await seed('barrier');

      await t.mutation(api.chatrooms.updateTeam, {
        sessionId,
        chatroomId,
        teamStructureId: 'solo@1',
        confirmation: 'explicit',
      });
      const head = await t.query(api.daemon.machineActionStream.getHead, {
        sessionId,
        machineId,
      });
      await t.mutation(api.daemon.machineActionStream.acknowledge, {
        sessionId,
        machineId,
        streamId: head.streamId,
        appliedSeq: head.seq,
      });

      await t.mutation(api.messages.sendMessage, {
        sessionId,
        chatroomId,
        senderRole: 'user',
        content: 'wake during switch',
        type: 'message',
      });
      await t.finishAllScheduledFunctions(() => vi.runAllTimers());

      const rows = await t.run((ctx) =>
        ctx.db
          .query('chatroom_machineCommandInbox')
          .withIndex('by_machine_seq', (q) => q.eq('machineId', machineId))
          .collect()
      );
      expect(rows.filter((row) => row.command.type === 'agent_wake')).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
