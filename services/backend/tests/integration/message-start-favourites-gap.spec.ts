/**
 * Characterization of the message-to-offline-team start versus the favourites plan.
 *
 * Evidence for the triage report, not a fix. It shows that for one stopped trio
 * room the start-all plan offers a favourite `change` for every permanent role
 * (so the start dialog would open), while a user message queues the same three
 * starts from the saved models with no favourite check and no way for the
 * webapp to learn which roles will start.
 *
 * When the message path gains a favourites check, update the second half.
 */

import { describe, expect, test, vi } from 'vitest';

import { api } from '../../convex/_generated/api';
import { buildMachineFavoriteScopeKey } from '../../convex/utils/machineFavoriteScopeKey';
import { t } from '../../test.setup';
import { createTestSession, registerMachineWithDaemon } from '../helpers/integration';
import { TEST_MODEL_OPENCODE } from '../helpers/test-models';

const TRIO_ROLES = ['coordinator', 'specifier', 'builder'] as const;
const SAVED_MODEL = 'older-model';

describe('message start versus favourites plan', () => {
  test('a user message starts a stopped team from saved models while the plan offers favourites', async () => {
    vi.useFakeTimers();
    try {
      const { sessionId } = await createTestSession('msg-start-fav-gap');
      const machineId = 'machine-msg-start-fav-gap';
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

      // The start-all control would open the dialog: three change offers.
      const plan = await t.query(api.agents.getAgentFavoritePlan, {
        sessionId: sessionId as never,
        chatroomId,
        mode: 'start',
      });
      expect(plan.offers.map((offer) => `${offer.role}:${offer.kind}`).sort()).toEqual([
        'builder:change',
        'coordinator:change',
        'specifier:change',
      ]);

      // A user message to the same stopped team queues starts with no check.
      await t.mutation(api.messages.sendMessage, {
        sessionId: sessionId as never,
        chatroomId,
        senderRole: 'user',
        content: 'wake the team',
        type: 'message',
      });
      await t.finishAllScheduledFunctions(() => vi.runAllTimers());

      const starts = await t.run(async (ctx) => {
        const rows = await ctx.db
          .query('chatroom_machineCommandInbox')
          .withIndex('by_machine_status_deadline', (q) => q.eq('machineId', machineId))
          .collect();
        return rows.flatMap((row) =>
          row.command.type === 'agent.requestStart'
            ? [{ role: row.command.role, model: row.command.model }]
            : []
        );
      });
      expect(starts.map((start) => start.role).sort()).toEqual([...TRIO_ROLES].sort());
      expect(starts.every((start) => start.model === SAVED_MODEL)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
