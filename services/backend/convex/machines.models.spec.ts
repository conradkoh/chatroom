/**
 * Machine model catalog roundtrip — arbitrary daemon-discovered model strings
 * persist and are served unchanged, so the server needs no model-name allowlist
 * or reasoning-vocabulary migration when a harness starts discovering models
 * locally (e.g. `codex-sdk` after runtime discovery landed).
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { t } from '../test.setup';
import { api } from './_generated/api';

/** Pre-upgrade snapshot: ids only the retired server catalog could produce. */
const PRE_UPGRADE = {
  'codex-sdk': ['openai/gpt-6.1-sol', 'openai/gpt-5.4-mini'],
};

/** What the machine's Codex CLI reports now — ids no production source lists. */
const FUTURE = {
  'codex-sdk': [
    'openai/gpt-6.2-sol',
    'openai/gpt-6.2-sol[reasoning=none]',
    'openai/gpt-6.2-sol[reasoning=ultra]',
    'openai/gpt-7-orion',
    'openai/gpt-7-orion[reasoning=persistent]',
  ],
  'claude-sdk': ['anthropic/claude-sonnet-5-5'],
};

async function createSession(id: string): Promise<SessionId> {
  const login = await t.mutation(api.auth.loginAnon, { sessionId: id as SessionId });
  expect(login.success).toBe(true);
  return id as SessionId;
}

async function registerMachine(sessionId: SessionId, machineId: string): Promise<void> {
  await t.mutation(api.machines.register, {
    sessionId,
    machineId,
    hostname: 'models-roundtrip-host',
    os: 'linux',
    availableHarnesses: ['codex-sdk'],
    availableModels: PRE_UPGRADE,
  });
}

function readHarnessRows(machineId: string) {
  return t.run((ctx) =>
    ctx.db
      .query('chatroom_machineHarnessModels')
      .withIndex('by_machine_harness', (q) => q.eq('machineId', machineId))
      .collect()
  );
}

async function readModelsRow(machineId: string) {
  const rows = await readHarnessRows(machineId);
  return Object.fromEntries(rows.map((row) => [row.agentHarness, row.models]));
}

/** A stored list big enough that "kept" and "replaced" can never be confused. */
const STORED_CODEX = Array.from({ length: 61 }, (_, i) => `openai/gpt-6.1-model-${i}`);
const STORED_SNAPSHOT = {
  'codex-sdk': STORED_CODEX,
  'claude-sdk': ['anthropic/claude-sonnet-5-5'],
};

async function seedRefreshBatch(sessionId: SessionId, machineId: string) {
  const chatroomId = await t.mutation(api.chatrooms.create, {
    sessionId,
    teamStructureId: 'duo@1',
  });
  const batchId = await t.run(async (ctx) => {
    const machine = await ctx.db
      .query('chatroom_machines')
      .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
      .first();
    const batchId = await ctx.db.insert('chatroom_capabilities_refresh_batches', {
      chatroomId,
      userId: machine!.userId,
      createdAt: Date.now(),
      expectedMachineCount: 1,
      finishedMachineCount: 0,
      aggregateStatus: 'pending',
    });
    await ctx.db.insert('chatroom_capabilities_refresh_machine_results', {
      batchId,
      chatroomId,
      machineId,
      status: 'pending',
      createdAt: Date.now(),
    });
    return batchId;
  });
  return { chatroomId, batchId };
}

test('refreshCapabilities stores and getMachineModels serves arbitrary future model strings', async () => {
  const machineId = 'models-roundtrip-serve-machine';
  const sessionId = await createSession('models-roundtrip-serve');
  await registerMachine(sessionId, machineId);

  await t.mutation(api.machines.refreshCapabilities, {
    sessionId,
    machineId,
    availableHarnesses: ['codex-sdk', 'claude-sdk'],
    availableModels: FUTURE,
  });

  const served = await t.query(api.machines.getMachineModels, { sessionId, machineId });
  expect(served.availableModels).toEqual(FUTURE);
  // The phantom id from the pre-upgrade snapshot is gone: a successful refresh replaces, never unions.
  expect(served.availableModels['codex-sdk']).not.toContain('openai/gpt-5.4-mini');
  expect(await readModelsRow(machineId)).toEqual(FUTURE);
});

test('repeating the same model lists does not churn the models row', async () => {
  const machineId = 'models-roundtrip-noop-machine';
  const sessionId = await createSession('models-roundtrip-noop');
  await registerMachine(sessionId, machineId);

  const refresh = () =>
    t.mutation(api.machines.refreshCapabilities, {
      sessionId,
      machineId,
      availableHarnesses: ['codex-sdk', 'claude-sdk'],
      availableModels: FUTURE,
    });

  await refresh();
  const firstRows = await readHarnessRows(machineId);
  // Guard against a same-millisecond write hiding behind an equal updatedAt.
  await new Promise((resolve) => setTimeout(resolve, 5));
  await refresh();
  const secondRows = await readHarnessRows(machineId);

  expect(secondRows.map((row) => [row._id, row.updatedAt])).toEqual(
    firstRows.map((row) => [row._id, row.updatedAt])
  );
});

test('another user cannot refresh or read this machine’s models', async () => {
  const machineId = 'models-roundtrip-owner-machine';
  const owner = await createSession('models-roundtrip-owner');
  const intruder = await createSession('models-roundtrip-intruder');
  await registerMachine(owner, machineId);

  await expect(
    t.mutation(api.machines.refreshCapabilities, {
      sessionId: intruder,
      machineId,
      availableHarnesses: ['codex-sdk'],
      availableModels: FUTURE,
    })
  ).rejects.toThrow(/different user/);

  await expect(
    t.query(api.machines.getMachineModels, { sessionId: intruder, machineId })
  ).resolves.toEqual({ availableModels: {} });
  await expect(
    t.query(api.machines.getMachineModels, { sessionId: owner, machineId })
  ).resolves.toEqual({ availableModels: PRE_UPGRADE });
});

describe('codex-sdk model write policy', () => {
  test('an empty Codex push never erases a stored non-empty Codex list', async () => {
    const machineId = 'models-policy-empty-machine';
    const sessionId = await createSession('models-policy-empty');
    await t.mutation(api.machines.register, {
      sessionId,
      machineId,
      hostname: 'models-policy-host',
      os: 'linux',
      availableHarnesses: ['codex-sdk', 'claude-sdk'],
      availableModels: STORED_SNAPSHOT,
    });

    const result = await t.mutation(api.machines.refreshCapabilities, {
      sessionId,
      machineId,
      availableHarnesses: ['codex-sdk', 'claude-sdk'],
      availableModels: { 'codex-sdk': [], 'claude-sdk': ['anthropic/claude-opus-5-5'] },
    });

    // Post-guard counts: the Codex list survived, the other harness still updated.
    expect(result.modelCounts).toEqual({ 'codex-sdk': 61, 'claude-sdk': 1 });
    const row = await readModelsRow(machineId);
    expect(row['codex-sdk']).toEqual(STORED_CODEX);
    expect(row['claude-sdk']).toEqual(['anthropic/claude-opus-5-5']);
  });

  test('a Codex push that omits the key also keeps the stored list', async () => {
    const machineId = 'models-policy-omitted-machine';
    const sessionId = await createSession('models-policy-omitted');
    await t.mutation(api.machines.register, {
      sessionId,
      machineId,
      hostname: 'models-policy-host',
      os: 'linux',
      availableHarnesses: ['codex-sdk', 'claude-sdk'],
      availableModels: STORED_SNAPSHOT,
    });

    const result = await t.mutation(api.machines.refreshCapabilities, {
      sessionId,
      machineId,
      availableHarnesses: ['codex-sdk', 'claude-sdk'],
      availableModels: { 'claude-sdk': ['anthropic/claude-opus-5-5'] },
    });

    expect(result.modelCounts?.['codex-sdk']).toBe(61);
    const row = await readModelsRow(machineId);
    expect(row['codex-sdk']).toEqual(STORED_CODEX);
  });

  test('a non-empty Codex push replaces exactly and removes the phantom id', async () => {
    const machineId = 'models-policy-replace-machine';
    const sessionId = await createSession('models-policy-replace');
    await registerMachine(sessionId, machineId);

    await t.mutation(api.machines.refreshCapabilities, {
      sessionId,
      machineId,
      availableHarnesses: ['codex-sdk', 'claude-sdk'],
      availableModels: FUTURE,
    });

    const row = await readModelsRow(machineId);
    expect(row['codex-sdk']).toEqual(FUTURE['codex-sdk']);
    expect(row['codex-sdk']).not.toContain('openai/gpt-5.4-mini');
  });

  test('Codex is removed only when it leaves availableHarnesses', async () => {
    const machineId = 'models-policy-uninstall-machine';
    const sessionId = await createSession('models-policy-uninstall');
    await t.mutation(api.machines.register, {
      sessionId,
      machineId,
      hostname: 'models-policy-host',
      os: 'linux',
      availableHarnesses: ['codex-sdk', 'claude-sdk'],
      availableModels: STORED_SNAPSHOT,
    });

    await t.mutation(api.machines.refreshCapabilities, {
      sessionId,
      machineId,
      availableHarnesses: ['claude-sdk'],
      availableModels: { 'claude-sdk': ['anthropic/claude-opus-5-5'] },
    });

    const row = await readModelsRow(machineId);
    expect(row).not.toHaveProperty('codex-sdk');
    const served = await t.query(api.machines.getMachineModels, { sessionId, machineId });
    expect(served.availableModels).not.toHaveProperty('codex-sdk');
  });

  test('non-protected harnesses may still shrink to empty', async () => {
    const machineId = 'models-policy-shrink-machine';
    const sessionId = await createSession('models-policy-shrink');
    await t.mutation(api.machines.register, {
      sessionId,
      machineId,
      hostname: 'models-policy-host',
      os: 'linux',
      availableHarnesses: ['opencode-sdk'],
      availableModels: { 'opencode-sdk': ['provider/test-model-a'] },
    });

    await t.mutation(api.machines.refreshCapabilities, {
      sessionId,
      machineId,
      availableHarnesses: ['opencode-sdk'],
      availableModels: { 'opencode-sdk': [] },
    });

    const row = await readModelsRow(machineId);
    expect(row['opencode-sdk']).toEqual([]);
  });

  test('a machine with no stored list gets the incoming map as-is', async () => {
    const machineId = 'models-policy-first-machine';
    const sessionId = await createSession('models-policy-first');
    await t.mutation(api.machines.register, {
      sessionId,
      machineId,
      hostname: 'models-policy-host',
      os: 'linux',
      availableHarnesses: ['codex-sdk', 'claude-sdk'],
    });

    await t.mutation(api.machines.refreshCapabilities, {
      sessionId,
      machineId,
      availableHarnesses: ['codex-sdk', 'claude-sdk'],
      availableModels: { 'codex-sdk': [], 'claude-sdk': ['x'] },
    });

    const row = await readModelsRow(machineId);
    expect(row).toEqual({ 'codex-sdk': [], 'claude-sdk': ['x'] });
  });
});

describe('refresh result model counts', () => {
  test('the batch result carries the reported counts', async () => {
    const machineId = 'models-counts-machine';
    const sessionId = await createSession('models-counts');
    await registerMachine(sessionId, machineId);
    const { batchId } = await seedRefreshBatch(sessionId, machineId);

    await t.mutation(api.machines.reportCapabilitiesRefreshResult, {
      sessionId,
      batchId,
      machineId,
      status: 'completed',
      modelCounts: { 'codex-sdk': 61, 'claude-sdk': 84 },
    });

    const batch = await t.query(api.machines.getCapabilitiesRefreshBatch, { sessionId, batchId });
    expect(batch!.machines[0]!.modelCounts).toEqual({ 'codex-sdk': 61, 'claude-sdk': 84 });
  });

  test('a duplicate report does not overwrite the first counts', async () => {
    const machineId = 'models-counts-duplicate-machine';
    const sessionId = await createSession('models-counts-duplicate');
    await registerMachine(sessionId, machineId);
    const { batchId } = await seedRefreshBatch(sessionId, machineId);

    const first = await t.mutation(api.machines.reportCapabilitiesRefreshResult, {
      sessionId,
      batchId,
      machineId,
      status: 'completed',
      modelCounts: { 'codex-sdk': 61 },
    });
    expect(first).toEqual({ ok: true, duplicate: false });

    const second = await t.mutation(api.machines.reportCapabilitiesRefreshResult, {
      sessionId,
      batchId,
      machineId,
      status: 'completed',
      modelCounts: { 'codex-sdk': 0 },
    });
    expect(second).toEqual({ ok: true, duplicate: true });

    const batch = await t.query(api.machines.getCapabilitiesRefreshBatch, { sessionId, batchId });
    expect(batch!.machines[0]!.modelCounts).toEqual({ 'codex-sdk': 61 });
  });

  test('a report without counts leaves the field absent', async () => {
    const machineId = 'models-counts-absent-machine';
    const sessionId = await createSession('models-counts-absent');
    await registerMachine(sessionId, machineId);
    const { batchId } = await seedRefreshBatch(sessionId, machineId);

    await t.mutation(api.machines.reportCapabilitiesRefreshResult, {
      sessionId,
      batchId,
      machineId,
      status: 'completed',
    });

    const batch = await t.query(api.machines.getCapabilitiesRefreshBatch, { sessionId, batchId });
    expect(batch!.machines[0]!.modelCounts).toBeUndefined();
  });

  test('non-integer and out-of-range counts are dropped, not stored', async () => {
    const machineId = 'models-counts-sanitize-machine';
    const sessionId = await createSession('models-counts-sanitize');
    await registerMachine(sessionId, machineId);
    const { batchId } = await seedRefreshBatch(sessionId, machineId);

    await t.mutation(api.machines.reportCapabilitiesRefreshResult, {
      sessionId,
      batchId,
      machineId,
      status: 'completed',
      modelCounts: { 'codex-sdk': 1.5, 'claude-sdk': -1, 'opencode-sdk': 100_001, 'pi-sdk': 3 },
    });

    const batch = await t.query(api.machines.getCapabilitiesRefreshBatch, { sessionId, batchId });
    expect(batch!.machines[0]!.modelCounts).toEqual({ 'pi-sdk': 3 });
  });
});

describe('antigravity-sdk capability roundtrip', () => {
  /** The SDK reports its wheel version and its one bare text model id. */
  const ANTIGRAVITY_VERSION = { version: '0.1.24', major: 0 };
  const ANTIGRAVITY_MODELS = { 'antigravity-sdk': ['gemini-4-hydrogen'] };

  test('register round-trips the SDK version and its singleton bare model to both projections', async () => {
    const machineId = 'models-antigravity-machine';
    const sessionId = await createSession('models-antigravity');

    await t.mutation(api.machines.register, {
      sessionId,
      machineId,
      hostname: 'models-antigravity-host',
      os: 'darwin',
      availableHarnesses: ['antigravity-sdk'],
      harnessVersions: { 'antigravity-sdk': ANTIGRAVITY_VERSION },
      availableModels: ANTIGRAVITY_MODELS,
    });

    await expect(t.query(api.machines.getMachineModels, { sessionId, machineId })).resolves.toEqual(
      { availableModels: ANTIGRAVITY_MODELS }
    );

    await expect(
      t.query(api.machines.getMachineCapabilities, { sessionId, machineId })
    ).resolves.toEqual({
      availableHarnesses: ['antigravity-sdk'],
      harnessVersions: { 'antigravity-sdk': ANTIGRAVITY_VERSION },
      reported: true,
    });
  });

  test('a repeated identical refresh never churns the Antigravity model row', async () => {
    const machineId = 'models-antigravity-noop-machine';
    const sessionId = await createSession('models-antigravity-noop');
    await t.mutation(api.machines.register, {
      sessionId,
      machineId,
      hostname: 'models-antigravity-host',
      os: 'darwin',
      availableHarnesses: ['antigravity-sdk'],
    });
    const refresh = () =>
      t.mutation(api.machines.refreshCapabilities, {
        sessionId,
        machineId,
        availableHarnesses: ['antigravity-sdk'],
        harnessVersions: { 'antigravity-sdk': ANTIGRAVITY_VERSION },
        availableModels: ANTIGRAVITY_MODELS,
      });

    await refresh();
    const first = await readHarnessRows(machineId);
    // Guard against a same-millisecond write hiding behind an equal updatedAt.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const result = await refresh();
    const second = await readHarnessRows(machineId);

    expect(result.modelCounts).toEqual({ 'antigravity-sdk': 1 });
    expect(second.map((row) => [row._id, row.updatedAt])).toEqual(
      first.map((row) => [row._id, row.updatedAt])
    );
    expect(Object.fromEntries(second.map((row) => [row.agentHarness, row.models]))).toEqual(
      ANTIGRAVITY_MODELS
    );
  });

  test('dropping Antigravity from the snapshot removes it from both projections', async () => {
    const machineId = 'models-antigravity-remove-machine';
    const sessionId = await createSession('models-antigravity-remove');
    await t.mutation(api.machines.register, {
      sessionId,
      machineId,
      hostname: 'models-antigravity-host',
      os: 'darwin',
      availableHarnesses: ['antigravity-sdk', 'claude-sdk'],
      harnessVersions: { 'antigravity-sdk': ANTIGRAVITY_VERSION },
      availableModels: { ...ANTIGRAVITY_MODELS, 'claude-sdk': ['anthropic/claude-sonnet-5-5'] },
    });

    // Next daemon snapshot: the interpreter or pinned wheel is gone, so Antigravity leaves the
    // report. A full snapshot replaces both projections — it does not merge with the old one.
    await t.mutation(api.machines.refreshCapabilities, {
      sessionId,
      machineId,
      availableHarnesses: ['claude-sdk'],
      harnessVersions: { 'claude-sdk': { version: '2.1.0', major: 2 } },
      availableModels: { 'claude-sdk': ['anthropic/claude-sonnet-5-5'] },
    });

    const models = await t.query(api.machines.getMachineModels, { sessionId, machineId });
    expect(models.availableModels).toEqual({ 'claude-sdk': ['anthropic/claude-sonnet-5-5'] });

    const capabilities = await t.query(api.machines.getMachineCapabilities, {
      sessionId,
      machineId,
    });
    expect(capabilities).toEqual({
      availableHarnesses: ['claude-sdk'],
      harnessVersions: { 'claude-sdk': { version: '2.1.0', major: 2 } },
      reported: true,
    });
  });
});
