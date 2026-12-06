/**
 * Read-trace regression for `agents.getAgentFavoritePlan` bandwidth.
 *
 * Calls the plan use case through a recording `db` wrapper, which is the read
 * seam. The tests check that start mode reads one harness row for each machine and
 * that apply mode reads neither status rows nor model catalogues.
 */

import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { buildMachineFavoriteScopeKey } from '../../convex/utils/machineFavoriteScopeKey';
import { getAgentFavoritePlan } from '../../src/domain/usecase/agent/top-agent-favorites';
import { t } from '../../test.setup';
import { createTestSession, registerMachineWithDaemon } from '../helpers/integration';
import { TEST_MODEL_OPENCODE } from '../helpers/test-models';

interface ReadStats {
  queries: Record<string, number>;
  rows: Record<string, number>;
  bytes: Record<string, number>;
}

function record(stats: ReadStats, table: string, value: unknown): void {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  stats.rows[table] = (stats.rows[table] ?? 0) + list.length;
  stats.bytes[table] = (stats.bytes[table] ?? 0) + JSON.stringify(list).length;
}

/** Wraps `db.query(table)...` chains and records every row a terminal call returns. */
function traceChain(target: unknown, table: string, stats: ReadStats): unknown {
  return new Proxy(target as object, {
    get(obj, prop, receiver) {
      const value = Reflect.get(obj, prop, receiver);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        const out = (value as (...a: unknown[]) => unknown).apply(obj, args);
        if (out && typeof (out as Promise<unknown>).then === 'function') {
          return (out as Promise<unknown>).then((rows) => {
            record(stats, table, rows);
            return rows;
          });
        }
        return out && typeof out === 'object' ? traceChain(out, table, stats) : out;
      };
    },
  });
}

function createStats(): ReadStats {
  return { queries: {}, rows: {}, bytes: {} };
}

describe('getAgentFavoritePlan read trace', () => {
  test('start reads each machine catalogue once and apply reads neither status nor catalogue', async () => {
    const { sessionId } = await createTestSession('plan-reads-start');
    const machineA = 'machine-plan-reads-a';
    const machineB = 'machine-plan-reads-b';
    await registerMachineWithDaemon(sessionId as never, machineA);
    await registerMachineWithDaemon(sessionId as never, machineB);
    const chatroomId = await t.mutation(api.chatrooms.create, {
      sessionId: sessionId as never,
      teamStructureId: 'trio@1',
    });
    const workspaceA = await t.mutation(api.workspaces.registerWorkspace, {
      sessionId: sessionId as never,
      chatroomId,
      machineId: machineA,
      workingDir: '/repo/trio-a',
      hostname: 'test-host-a',
      registeredBy: 'coordinator',
    });
    // Seed the second active workspace directly; the public registration flow
    // enforces the product's one-workspace policy for each chatroom.
    const workspaceB = await t.run((ctx) =>
      ctx.db.insert('chatroom_workspaces', {
        chatroomId,
        machineId: machineB,
        workingDir: '/repo/trio-b',
        hostname: 'test-host-b',
        registeredAt: Date.now(),
        registeredBy: 'coordinator',
      })
    );
    const modelA = TEST_MODEL_OPENCODE;
    const modelB = 'provider/only-on-b';
    for (const [machineId, model] of [
      [machineA, modelA],
      [machineB, modelB],
    ] as const) {
      for (const role of ['coordinator', 'specifier', 'builder']) {
        await t.mutation(api.machineConfigFavorites.setMachineConfigFavorites, {
          sessionId: sessionId as never,
          machineId,
          teamRoleKey: buildMachineFavoriteScopeKey('trio', role),
          favorites: [{ agentHarness: 'opencode-sdk', model }],
        });
      }
    }
    const catalogueA = [
      modelA,
      ...Array.from({ length: 5000 }, (_, i) => `provider/a-${i}-padding-xxxxxxxx`),
    ];
    const catalogueB = [
      modelB,
      ...Array.from({ length: 3000 }, (_, i) => `provider/b-${i}-padding-yyyyyyyy`),
    ];
    const rowA = {
      machineId: machineA,
      agentHarness: 'opencode-sdk',
      models: catalogueA,
      updatedAt: Date.now(),
    };
    const rowB = {
      machineId: machineB,
      agentHarness: 'opencode-sdk',
      models: catalogueB,
      updatedAt: Date.now(),
    };
    const piRowA = {
      machineId: machineA,
      agentHarness: 'pi-sdk',
      models: Array.from({ length: 20_000 }, (_, i) => `pi/model-${i}-padded-xxxxxxxxxxxxxxxx`),
      updatedAt: Date.now(),
    };
    await t.run(async (ctx) => {
      for (const machineId of [machineA, machineB]) {
        const stored = await ctx.db
          .query('chatroom_machineHarnessModels')
          .withIndex('by_machine_harness', (q) => q.eq('machineId', machineId))
          .collect();
        for (const row of stored) {
          await ctx.db.delete('chatroom_machineHarnessModels', row._id);
        }
        const legacy = await ctx.db
          .query('chatroom_machineAvailableModels')
          .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
          .collect();
        for (const row of legacy) await ctx.db.delete('chatroom_machineAvailableModels', row._id);
      }
      await ctx.db.insert('chatroom_machineHarnessModels', rowA);
      await ctx.db.insert('chatroom_machineHarnessModels', rowB);
      await ctx.db.insert('chatroom_machineHarnessModels', piRowA);
    });
    const room = await t.run((ctx) => ctx.db.get('chatroom_rooms', chatroomId));

    const tracePlan = async (mode: 'start' | 'apply', workspaceId?: Id<'chatroom_workspaces'>) => {
      const stats = createStats();
      const plan = await t.run(async (ctx) => {
        const db = new Proxy(ctx.db, {
          get(obj, prop, receiver) {
            const value = Reflect.get(obj, prop, receiver);
            if (prop === 'query') {
              return (table: string) => {
                stats.queries[table] = (stats.queries[table] ?? 0) + 1;
                return traceChain(
                  (value as (table: string) => unknown).call(obj, table),
                  table,
                  stats
                );
              };
            }
            if (prop === 'get' && typeof value === 'function') {
              return async (table: string, id: Id<never>) => {
                const doc = await (value as (...args: unknown[]) => Promise<unknown>).call(
                  obj,
                  table,
                  id
                );
                record(stats, table, doc);
                return doc;
              };
            }
            return typeof value === 'function' ? value.bind(obj) : value;
          },
        });
        return getAgentFavoritePlan({ ...ctx, db } as never, {
          chatroomId,
          mode,
          ...(workspaceId ? { workspaceId } : {}),
          requestedBy: room!.ownerId,
        });
      });
      return { plan, stats };
    };

    const { plan, stats } = await tracePlan('start');
    expect(stats.queries['chatroom_machineHarnessModels']).toBe(2);
    expect(stats.bytes['chatroom_machineHarnessModels']).toBeLessThanOrEqual(
      JSON.stringify([rowA, rowB]).length + 1024
    );
    expect(stats.bytes['chatroom_machineHarnessModels']).toBeLessThan(
      JSON.stringify([piRowA]).length
    );
    expect(stats.queries['chatroom_machineAvailableModels'] ?? 0).toBe(0);
    expect(plan.offers).toHaveLength(6);
    expect(
      plan.offers
        .filter((offer) => offer.workspaceId === workspaceA)
        .map((offer) => offer.favourite.model)
    ).toEqual([modelA, modelA, modelA]);
    expect(
      plan.offers
        .filter((offer) => offer.workspaceId === workspaceB)
        .map((offer) => offer.favourite.model)
    ).toEqual([modelB, modelB, modelB]);

    const { plan: applyPlan, stats: applyStats } = await tracePlan('apply', workspaceA);
    expect(applyPlan.offers).toHaveLength(3);
    expect(applyPlan.offers.every((offer) => offer.kind === 'candidate')).toBe(true);
    expect(applyStats.queries['chatroom_agentRoleStatusReadModel'] ?? 0).toBe(0);
    expect(applyStats.rows['chatroom_machineAvailableModels'] ?? 0).toBe(0);
    expect(applyStats.queries['chatroom_machineAvailableModels'] ?? 0).toBe(0);
    expect(applyStats.bytes['chatroom_machineAvailableModels'] ?? 0).toBe(0);
    expect(applyStats.rows['chatroom_machineHarnessModels'] ?? 0).toBe(0);
    expect(applyStats.queries['chatroom_machineHarnessModels'] ?? 0).toBe(0);
    expect(applyStats.bytes['chatroom_machineHarnessModels'] ?? 0).toBe(0);
  });
});
