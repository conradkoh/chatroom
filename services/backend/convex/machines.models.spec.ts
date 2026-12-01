/**
 * Machine model persistence — public Convex API regression.
 *
 * Proves the daemon-published snapshot is stored verbatim (no backend union or
 * allowlist), scoped to one owner's machine, idempotent, and untouched by
 * heartbeats. Uses real mutations/queries against the test DB; `t.run` is only
 * used to inspect row count and `updatedAt`.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { expect, test, vi } from 'vitest';

import { t } from '../test.setup';
import { api } from './_generated/api';

const CLAUDE = ['anthropic/claude-sonnet-4-6', 'anthropic/claude-sonnet-4-6[effort=high]'];
const OLD_CODEX = ['openai/gpt-5.4-mini', 'openai/gpt-5.4-mini[reasoning=high]'];
const FUTURE_CODEX = [
  'openai/future-codex',
  'openai/future-codex[reasoning=low]',
  'openai/future-codex[reasoning=max]',
];

async function createTestSession(id: string) {
  const login = await t.mutation(api.auth.loginAnon, { sessionId: id as SessionId });
  expect(login.success).toBe(true);
  return id as SessionId;
}

async function registerMachine(
  sessionId: SessionId,
  machineId: string,
  availableModels: Record<string, string[]>
) {
  await t.mutation(api.machines.register, {
    sessionId,
    machineId,
    hostname: `host-${machineId}`,
    os: 'linux',
    availableHarnesses: ['codex-sdk', 'claude-sdk'],
    availableModels,
  });
}

function readModelRows(machineId: string) {
  return t.run(async (ctx) =>
    ctx.db
      .query('chatroom_machineAvailableModels')
      .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
      .collect()
  );
}

test('publishes the exact replacement snapshot and leaves another machine untouched', async () => {
  const sessionId = await createTestSession('machine-models-owner');
  const machineA = 'machine-models-a';
  const machineB = 'machine-models-b';
  const oldModels = { 'codex-sdk': OLD_CODEX, 'claude-sdk': CLAUDE };
  await registerMachine(sessionId, machineA, oldModels);
  await registerMachine(sessionId, machineB, oldModels);

  const freshModels = { 'codex-sdk': FUTURE_CODEX, 'claude-sdk': CLAUDE };
  await t.mutation(api.machines.refreshCapabilities, {
    sessionId,
    machineId: machineA,
    availableHarnesses: ['codex-sdk', 'claude-sdk'],
    availableModels: freshModels,
  });

  const modelsA = await t.query(api.machines.getMachineModels, { sessionId, machineId: machineA });
  const modelsB = await t.query(api.machines.getMachineModels, { sessionId, machineId: machineB });

  // Exactly the daemon's replacement — a future id absent from the frozen
  // fallback is accepted, and no old id is unioned back in.
  expect(modelsA.availableModels).toEqual(freshModels);
  expect(modelsA.availableModels['codex-sdk']).not.toContain('openai/gpt-5.4-mini');
  // Host scope: refreshing A does not touch B.
  expect(modelsB.availableModels).toEqual(oldModels);
});

test('a different owner cannot read or write another machine models', async () => {
  const ownerSession = await createTestSession('machine-models-owner-2');
  const otherSession = await createTestSession('machine-models-other');
  const machineId = 'machine-models-private';
  const models = { 'codex-sdk': FUTURE_CODEX, 'claude-sdk': CLAUDE };
  await registerMachine(ownerSession, machineId, models);

  // Preserved API: an unauthorized read is an empty map, not an error.
  const unauthorizedRead = await t.query(api.machines.getMachineModels, {
    sessionId: otherSession,
    machineId,
  });
  expect(unauthorizedRead).toEqual({ availableModels: {} });

  await expect(
    t.mutation(api.machines.refreshCapabilities, {
      sessionId: otherSession,
      machineId,
      availableHarnesses: ['codex-sdk'],
      availableModels: { 'codex-sdk': ['openai/hijacked'] },
    })
  ).rejects.toThrow();

  const stillOwned = await t.query(api.machines.getMachineModels, {
    sessionId: ownerSession,
    machineId,
  });
  expect(stillOwned.availableModels).toEqual(models);
});

test('repeating the same snapshot keeps one row and its updatedAt; heartbeat leaves it alone', async () => {
  const T0 = 1_700_000_000_000;
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(T0);
    const sessionId = await createTestSession('machine-models-idempotent');
    const machineId = 'machine-models-idempotent';
    const models = { 'codex-sdk': FUTURE_CODEX, 'claude-sdk': CLAUDE };
    await registerMachine(sessionId, machineId, models);

    const firstRows = await readModelRows(machineId);
    expect(firstRows).toHaveLength(1);
    expect(firstRows[0]?.updatedAt).toBe(T0);

    // Later identical publish: one indexed row, unchanged timestamp.
    vi.setSystemTime(T0 + 10_000);
    await t.mutation(api.machines.refreshCapabilities, {
      sessionId,
      machineId,
      availableHarnesses: ['codex-sdk', 'claude-sdk'],
      availableModels: models,
    });
    const afterRepeat = await readModelRows(machineId);
    expect(afterRepeat).toHaveLength(1);
    expect(afterRepeat[0]?.updatedAt).toBe(T0);
    expect(afterRepeat[0]?.availableModels).toEqual(models);

    // Heartbeats are liveness only; they never rewrite model data.
    vi.setSystemTime(T0 + 20_000);
    await t.mutation(api.machines.daemonHeartbeat, { sessionId, machineId });
    const afterHeartbeat = await readModelRows(machineId);
    expect(afterHeartbeat).toHaveLength(1);
    expect(afterHeartbeat[0]?.updatedAt).toBe(T0);
    expect(afterHeartbeat[0]?.availableModels).toEqual(models);
  } finally {
    vi.useRealTimers();
  }
});
