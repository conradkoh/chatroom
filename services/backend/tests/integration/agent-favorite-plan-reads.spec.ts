/**
 * Read-trace regression for `agents.getAgentFavoritePlan` bandwidth.
 *
 * Calls the plan use case through a recording `db` wrapper (a read seam, not a
 * mock of any collaborator) and counts the rows and bytes read per table.
 * Apply mode is the reactive mode: it must not read the status table (its rows
 * are patched by every heartbeat) and must read the large model catalogue at
 * most once per machine.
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

describe('getAgentFavoritePlan read trace', () => {
  test('apply mode skips status rows and reads the model catalogue once', async () => {
    const { sessionId } = await createTestSession('plan-reads');
    const machineId = 'machine-plan-reads';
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
    for (const role of ['coordinator', 'specifier', 'builder']) {
      await t.mutation(api.machineConfigFavorites.setMachineConfigFavorites, {
        sessionId: sessionId as never,
        machineId,
        teamRoleKey: buildMachineFavoriteScopeKey('trio', role),
        favorites: [{ agentHarness: 'opencode-sdk', model: TEST_MODEL_OPENCODE }],
      });
    }
    // ~265 KB catalogue, the size documented on `chatroom_machineAvailableModels`.
    const catalogue = Array.from(
      { length: 5000 },
      (_, i) => `provider/model-${i}-padding-xxxxxxxx`
    );
    await t.run(async (ctx) => {
      const stored = await ctx.db
        .query('chatroom_machineAvailableModels')
        .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
        .collect();
      for (const row of stored) await ctx.db.delete('chatroom_machineAvailableModels', row._id);
      await ctx.db.insert('chatroom_machineAvailableModels', {
        machineId,
        availableModels: { 'opencode-sdk': [TEST_MODEL_OPENCODE, ...catalogue] },
        updatedAt: Date.now(),
      });
    });
    const room = await t.run((ctx) => ctx.db.get('chatroom_rooms', chatroomId));
    const stats: ReadStats = { queries: {}, rows: {}, bytes: {} };

    const plan = await t.run(async (ctx) => {
      const db = new Proxy(ctx.db, {
        get(obj, prop, receiver) {
          const value = Reflect.get(obj, prop, receiver);
          if (prop === 'query') {
            return (table: string) => {
              stats.queries[table] = (stats.queries[table] ?? 0) + 1;
              return traceChain((value as (t: string) => unknown).call(obj, table), table, stats);
            };
          }
          if (prop === 'get' && typeof value === 'function') {
            return async (table: string, id: Id<never>) => {
              const doc = await (value as (...a: unknown[]) => Promise<unknown>).call(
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
        mode: 'apply',
        workspaceId,
        requestedBy: room!.ownerId,
      });
    });

    console.info('plan read trace', JSON.stringify(stats));
    expect(plan.offers.length).toBe(3);
    // Heartbeats patch status rows, so a reactive plan must not read them.
    expect(stats.queries['chatroom_agentRoleStatusReadModel'] ?? 0).toBe(0);
    // The catalogue is read once per machine, not once per role.
    expect(stats.rows['chatroom_machineAvailableModels'] ?? 0).toBeLessThanOrEqual(1);
  });
});
