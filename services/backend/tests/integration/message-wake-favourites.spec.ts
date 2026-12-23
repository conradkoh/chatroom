/**
 * Proves that the message-wake plan and scheduled wake share the same role set.
 */

import { getBuiltinRolesForTeam } from '@workspace/shared/domain/agent-role';
import { describe, expect, test, vi } from 'vitest';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { buildMachineFavoriteScopeKey } from '../../convex/utils/machineFavoriteScopeKey';
import { registerWorkspace } from '../../src/domain/usecase/workspace/register-workspace';
import { t } from '../../test.setup';
import { createTestSession, registerMachineWithDaemon } from '../helpers/integration';
import { TEST_MODEL_OPENCODE } from '../helpers/test-models';

const TRIO_ROLES = ['coordinator', 'specifier', 'builder'] as const;
const TRIO_TEAM_ROLES = getBuiltinRolesForTeam('trio');
const SAVED_MODEL = 'older-model';

async function seedStoppedTrio(suffix: string) {
  const { sessionId } = await createTestSession(`wake-favourites-${suffix}`);
  const machineId = `machine-wake-favourites-${suffix}`;
  await registerMachineWithDaemon(sessionId as never, machineId);
  const chatroomId = await t.mutation(api.chatrooms.create, {
    sessionId: sessionId as never,
    teamStructureId: 'trio@1',
  });
  const workspaceId = await t.mutation(api.workspaces.registerWorkspace, {
    sessionId: sessionId as never,
    chatroomId,
    machineId,
    workingDir: '/repo/trio',
    hostname: 'test-host',
    registeredBy: 'coordinator',
  });
  await t.mutation(api.workspaces.setPrimaryWorkspaceForChatroom, {
    sessionId: sessionId as never,
    chatroomId,
    workspaceId,
  });
  for (const role of TRIO_ROLES) {
    await t.mutation(api.machineConfigFavorites.setMachineConfigFavorites, {
      sessionId: sessionId as never,
      machineId,
      teamRoleKey: buildMachineFavoriteScopeKey('trio', role),
      favorites: [{ agentHarness: 'opencode-sdk', model: TEST_MODEL_OPENCODE }],
    });
    await t.mutation(api.agents.saveConfig, {
      sessionId: sessionId as never,
      chatroomId,
      workspaceId,
      role,
      machineId,
      agentHarness: 'opencode-sdk',
      model: SAVED_MODEL,
      workingDir: '/repo/trio',
    });
  }
  return { sessionId, machineId, chatroomId, workspaceId };
}

async function wakeCommands(machineId: string) {
  return t.run(async (ctx) => {
    const rows = await ctx.db
      .query('chatroom_machineCommandInbox')
      .withIndex('by_machine_status_deadline', (q) => q.eq('machineId', machineId))
      .collect();
    return rows.filter((row) => row.command.type === 'agent_wake').map((row) => row.command);
  });
}

async function savedLaunchModels(chatroomId: Id<'chatroom_rooms'>) {
  return t.run(async (ctx) => {
    const rows = await ctx.db
      .query('chatroom_agentLastSentLaunchRequests')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .collect();
    return rows.map((row) => row.model);
  });
}

describe('message wake favourites plan', () => {
  test('a stopped trio offers the roles and the wake action names the whole team', async () => {
    vi.useFakeTimers();
    try {
      const { sessionId, machineId, chatroomId, workspaceId } = await seedStoppedTrio('agreement');

      const plan = await t.query(api.agents.getAgentFavoritePlan, {
        sessionId: sessionId as never,
        chatroomId,
        mode: 'wake',
      });
      expect(plan.offers.map((offer) => `${offer.role}:${offer.kind}`).sort()).toEqual([
        'builder:change',
        'coordinator:change',
        'specifier:change',
      ]);
      const applied = await t.mutation(api.agents.applyTopAgentFavorites, {
        sessionId: sessionId as never,
        chatroomId,
        mode: 'start',
        expectedTeam: plan.activeTeam!,
        reviewed: plan.offers.map(({ role, workspaceId, favourite, expectedRequestId }) => ({
          role,
          workspaceId,
          favourite,
          expectedRequestId,
        })),
      });
      expect(applied.outcome).toBe('complete');
      if (applied.outcome === 'complete') expect(applied.slots).toHaveLength(3);

      await t.mutation(api.messages.sendMessage, {
        sessionId: sessionId as never,
        chatroomId,
        senderRole: 'user',
        content: 'wake the team',
        type: 'message',
      });
      await t.finishAllScheduledFunctions(() => vi.runAllTimers());

      // The wake carries the whole team role set; the daemon decides per role
      // from its applied configuration.
      const wakes = await wakeCommands(machineId);
      expect(wakes).toHaveLength(1);
      expect(wakes[0]).toEqual({
        type: 'agent_wake',
        chatroomId,
        workspaceId,
        workingDir: '/repo/trio',
        roles: [...TRIO_TEAM_ROLES],
      });
      expect(wakes[0].roles).toEqual(expect.arrayContaining([...TRIO_ROLES]));
    } finally {
      vi.useRealTimers();
    }
  });

  test('sending with current appends one wake action and keeps the saved models', async () => {
    vi.useFakeTimers();
    try {
      const { sessionId, machineId, chatroomId } = await seedStoppedTrio('current-config');
      await t.query(api.agents.getAgentFavoritePlan, {
        sessionId: sessionId as never,
        chatroomId,
        mode: 'wake',
      });
      await t.mutation(api.messages.sendMessage, {
        sessionId: sessionId as never,
        chatroomId,
        senderRole: 'user',
        content: 'send with current',
        type: 'message',
      });
      await t.finishAllScheduledFunctions(() => vi.runAllTimers());
      const wakes = await wakeCommands(machineId);
      expect(wakes).toHaveLength(1);
      expect(wakes[0]).toMatchObject({
        type: 'agent_wake',
        chatroomId,
        workingDir: '/repo/trio',
      });
      // The wake never rewrites the saved configuration; the daemon starts from
      // its applied configuration stream.
      expect(await savedLaunchModels(chatroomId)).toEqual(
        Array.from({ length: TRIO_ROLES.length }, () => SAVED_MODEL)
      );
    } finally {
      vi.useRealTimers();
    }
  });

  test('the wake plan excludes an online role', async () => {
    const { sessionId, chatroomId, workspaceId, machineId } = await seedStoppedTrio('online-role');
    await t.run((ctx) =>
      ctx.db.insert('chatroom_agentRoleStatusReadModel', {
        chatroomId,
        workspaceId,
        role: 'builder',
        roleKind: 'persistent',
        status: 'working',
        machineId,
        workingDir: '/repo/trio',
        projectedAt: Date.now(),
      })
    );
    const plan = await t.query(api.agents.getAgentFavoritePlan, {
      sessionId: sessionId as never,
      chatroomId,
      mode: 'wake',
    });
    expect(plan.offers.map((offer) => offer.role).sort()).toEqual(['coordinator', 'specifier']);
  });

  test('wake plans only the primary workspace and the wake names it', async () => {
    vi.useFakeTimers();
    try {
      const { sessionId, chatroomId, workspaceId, machineId } =
        await seedStoppedTrio('primary-only');
      const otherWorkspaceId = await t.run((ctx) =>
        registerWorkspace(ctx, {
          chatroomId,
          machineId,
          workingDir: '/repo/other',
          hostname: 'test-host',
          registeredBy: 'coordinator',
        })
      );
      for (const role of TRIO_ROLES) {
        await t.mutation(api.agents.saveConfig, {
          sessionId: sessionId as never,
          chatroomId,
          workspaceId: otherWorkspaceId,
          role,
          machineId,
          agentHarness: 'opencode-sdk',
          model: SAVED_MODEL,
          workingDir: '/repo/other',
        });
      }
      const startPlan = await t.query(api.agents.getAgentFavoritePlan, {
        sessionId: sessionId as never,
        chatroomId,
        mode: 'start',
      });
      const wakePlan = await t.query(api.agents.getAgentFavoritePlan, {
        sessionId: sessionId as never,
        chatroomId,
        mode: 'wake',
      });
      expect(new Set(startPlan.offers.map((offer) => offer.workspaceId))).toEqual(
        new Set([workspaceId, otherWorkspaceId])
      );
      expect(new Set(wakePlan.offers.map((offer) => offer.workspaceId))).toEqual(
        new Set([workspaceId])
      );
      await t.mutation(api.messages.sendMessage, {
        sessionId: sessionId as never,
        chatroomId,
        senderRole: 'user',
        content: 'wake primary',
        type: 'message',
      });
      await t.finishAllScheduledFunctions(() => vi.runAllTimers());
      const wakes = await wakeCommands(machineId);
      expect(wakes).toHaveLength(1);
      expect(wakes[0]).toMatchObject({
        type: 'agent_wake',
        chatroomId,
        workspaceId,
        workingDir: '/repo/trio',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  test('rejects wake mode at both public endpoint boundaries', async () => {
    const { sessionId, chatroomId, workspaceId } = await seedStoppedTrio('endpoint-boundary');
    const plan = await t.query(api.agents.getAgentFavoritePlan, {
      sessionId: sessionId as never,
      chatroomId,
      mode: 'wake',
    });
    await expect(
      t.query(api.agents.getAgentFavoritePlan, {
        sessionId: sessionId as never,
        chatroomId,
        mode: 'wake',
        workspaceId,
      })
    ).rejects.toThrow('Wake mode does not accept a workspace');
    await expect(
      t.mutation(api.agents.applyTopAgentFavorites, {
        sessionId: sessionId as never,
        chatroomId,
        mode: 'wake',
        expectedTeam: plan.activeTeam!,
        reviewed: [],
      } as never)
    ).rejects.toThrow(/Validator error: Expected one of literal, literal, got `.*wake.*`/);
  });

  test('an empty wake returns the active assignment and no offers', async () => {
    const { sessionId, chatroomId, workspaceId, machineId } = await seedStoppedTrio('empty-wake');
    await t.run(async (ctx) => {
      for (const role of TRIO_ROLES) {
        await ctx.db.insert('chatroom_agentRoleStatusReadModel', {
          chatroomId,
          workspaceId,
          role,
          roleKind: 'persistent',
          status: 'working',
          machineId,
          workingDir: '/repo/trio',
          projectedAt: Date.now(),
        });
      }
    });
    const plan = await t.query(api.agents.getAgentFavoritePlan, {
      sessionId: sessionId as never,
      chatroomId,
      mode: 'wake',
    });
    expect(plan.activeTeam).not.toBeNull();
    expect(plan.offers).toEqual([]);
  });
});
