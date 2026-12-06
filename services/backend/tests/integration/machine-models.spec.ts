/**
 * Machine Models Integration Tests
 *
 * The daemon model catalog lives in `chatroom_machineHarnessModels`, split from
 * `chatroom_machineCapabilities` so the capabilities row (harnesses + versions)
 * stays small and cheap for `listMachines` / `getMachineCapabilities` readers.
 *
 * 1. register with availableModels → models row created, capabilities row has no models
 * 2. re-registering the same machine updates the models row
 * 3. refreshCapabilities writes models only to the models row
 * 4. refreshCapabilities with SAME availableModels twice → models write suppressed
 * 5. refreshCapabilities with availableModels=undefined → models row NOT clobbered
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import { t } from '../../test.setup';
import { createTestSession } from '../helpers/integration';
import { TEST_MODEL_PROVIDER_A, TEST_MODEL_PROVIDER_B } from '../helpers/test-models';

function readModelsRow(machineId: string) {
  return t.run(async (ctx) =>
    ctx.db
      .query('chatroom_machineHarnessModels')
      .withIndex('by_machine_harness', (q) => q.eq('machineId', machineId))
      .first()
  );
}

function readModelsRows(machineId: string) {
  return t.run(async (ctx) =>
    ctx.db
      .query('chatroom_machineHarnessModels')
      .withIndex('by_machine_harness', (q) => q.eq('machineId', machineId))
      .collect()
  );
}

function readCapabilitiesRow(machineId: string) {
  return t.run(async (ctx) =>
    ctx.db
      .query('chatroom_machineCapabilities')
      .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
      .first()
  );
}

describe('chatroom_machineHarnessModels model catalog', () => {
  test('register with availableModels writes models to the models row only', async () => {
    const { sessionId } = await createTestSession('mm-register-create');
    const machineId = 'mm-machine-register-create';
    const models = { 'opencode-sdk': [TEST_MODEL_PROVIDER_A, 'provider/gpt-4o'] };

    await t.mutation(api.machines.register, {
      sessionId,
      machineId,
      hostname: 'test-host',
      os: 'darwin',
      availableHarnesses: ['opencode-sdk'],
      availableModels: models,
    });

    const modelsRow = await readModelsRow(machineId);
    expect(modelsRow).not.toBeNull();
    expect(modelsRow!.machineId).toBe(machineId);
    expect(modelsRow!.models).toEqual(models[modelsRow!.agentHarness] ?? []);
    expect(modelsRow!.updatedAt).toBeGreaterThan(0);
    await expect(t.query(api.machines.getMachineModels, { sessionId, machineId })).resolves.toEqual(
      { availableModels: models }
    );

    const capabilities = await readCapabilitiesRow(machineId);
    expect(capabilities).not.toBeNull();
    expect(capabilities).not.toHaveProperty('availableModels');
    expect(capabilities!.availableHarnesses).toEqual(['opencode-sdk']);
  });

  test('re-registering the same machine updates the models row and keeps one row', async () => {
    const { sessionId } = await createTestSession('mm-register-update');
    const machineId = 'mm-machine-register-update';
    const modelsV1 = { 'opencode-sdk': [TEST_MODEL_PROVIDER_A] };
    const modelsV2 = { 'opencode-sdk': [TEST_MODEL_PROVIDER_A, TEST_MODEL_PROVIDER_B] };

    await t.mutation(api.machines.register, {
      sessionId,
      machineId,
      hostname: 'test-host',
      os: 'darwin',
      availableHarnesses: ['opencode-sdk'],
      availableModels: modelsV1,
    });

    await t.mutation(api.machines.register, {
      sessionId,
      machineId,
      hostname: 'test-host',
      os: 'darwin',
      availableHarnesses: ['opencode-sdk'],
      availableModels: modelsV2,
    });

    const rows = await readModelsRows(machineId);
    expect(rows).toHaveLength(1);
    expect(Object.fromEntries(rows.map((row) => [row.agentHarness, row.models]))).toEqual(modelsV2);

    const capabilities = await readCapabilitiesRow(machineId);
    expect(capabilities).not.toHaveProperty('availableModels');
  });

  test('refreshCapabilities with availableModels writes models to the models row only', async () => {
    const { sessionId } = await createTestSession('mm-refresh-update');
    const machineId = 'mm-machine-refresh-update';
    const modelsV1 = { 'opencode-sdk': [TEST_MODEL_PROVIDER_A] };
    const modelsV2 = {
      'opencode-sdk': [TEST_MODEL_PROVIDER_A, 'provider/gpt-4o'],
      'pi-sdk': ['pi-model'],
    };

    await t.mutation(api.machines.register, {
      sessionId,
      machineId,
      hostname: 'test-host',
      os: 'darwin',
      availableHarnesses: ['opencode-sdk'],
      availableModels: modelsV1,
    });

    await t.mutation(api.machines.refreshCapabilities, {
      sessionId,
      machineId,
      availableHarnesses: ['opencode-sdk'],
      availableModels: modelsV2,
    });

    const modelsRow = await readModelsRow(machineId);
    expect(modelsRow).not.toBeNull();
    expect(modelsRow!.models).toEqual(modelsV2[modelsRow!.agentHarness] ?? []);

    const capabilities = await readCapabilitiesRow(machineId);
    expect(capabilities).not.toHaveProperty('availableModels');
  });

  test('refreshCapabilities with SAME availableModels twice suppresses the second models write', async () => {
    const { sessionId } = await createTestSession('mm-refresh-noop');
    const machineId = 'mm-machine-refresh-noop';
    const models = { 'opencode-sdk': [TEST_MODEL_PROVIDER_A] };

    await t.mutation(api.machines.register, {
      sessionId,
      machineId,
      hostname: 'test-host',
      os: 'darwin',
      availableHarnesses: ['opencode-sdk'],
      availableModels: models,
    });

    const rowAfterFirst = await readModelsRow(machineId);

    // Wait a bit to ensure updatedAt would differ if a write happened
    await new Promise((r) => setTimeout(r, 5));

    // Second refresh — identical content; the models write must be a no-op
    await t.mutation(api.machines.refreshCapabilities, {
      sessionId,
      machineId,
      availableHarnesses: ['opencode-sdk'],
      availableModels: models,
    });

    const rowAfterSecond = await readModelsRow(machineId);
    expect(rowAfterSecond!._id).toBe(rowAfterFirst!._id);
    expect(rowAfterSecond!.updatedAt).toBe(rowAfterFirst!.updatedAt);
    expect(rowAfterSecond!.models).toEqual(models[rowAfterSecond!.agentHarness] ?? []);
  });

  test('refreshCapabilities with availableModels=undefined does NOT clobber the models row', async () => {
    const { sessionId } = await createTestSession('mm-refresh-undefined');
    const machineId = 'mm-machine-refresh-undefined';
    const models = { 'opencode-sdk': [TEST_MODEL_PROVIDER_A] };

    await t.mutation(api.machines.register, {
      sessionId,
      machineId,
      hostname: 'test-host',
      os: 'darwin',
      availableHarnesses: ['opencode-sdk'],
      availableModels: models,
    });

    // Refresh without models (old daemon, or harness not yet discovered)
    await t.mutation(api.machines.refreshCapabilities, {
      sessionId,
      machineId,
      availableHarnesses: ['opencode-sdk'],
      // availableModels intentionally omitted
    });

    const modelsRow = await readModelsRow(machineId);
    expect(modelsRow).not.toBeNull();
    expect(modelsRow!.models).toEqual(models[modelsRow!.agentHarness] ?? []);
  });

  test('an old daemon pushing an empty codex-sdk list cannot erase the stored Codex list', async () => {
    const { sessionId } = await createTestSession('mm-codex-guard');
    const machineId = 'mm-machine-codex-guard';
    const codexModels = ['openai/gpt-6.1-sol', 'openai/gpt-6.1-sol[reasoning=none]'];

    await t.mutation(api.machines.register, {
      sessionId,
      machineId,
      hostname: 'test-host',
      os: 'darwin',
      availableHarnesses: ['codex-sdk', 'claude-sdk'],
      availableModels: { 'codex-sdk': codexModels, 'claude-sdk': [TEST_MODEL_PROVIDER_A] },
    });

    // A pre-discovery daemon overlays the retired server `[]` onto its local list.
    const result = await t.mutation(api.machines.refreshCapabilities, {
      sessionId,
      machineId,
      availableHarnesses: ['codex-sdk', 'claude-sdk'],
      availableModels: { 'codex-sdk': [], 'claude-sdk': [TEST_MODEL_PROVIDER_B] },
    });

    const served = await t.query(api.machines.getMachineModels, { sessionId, machineId });
    expect(served.availableModels['codex-sdk']).toEqual(codexModels);
    expect(served.availableModels['claude-sdk']).toEqual([TEST_MODEL_PROVIDER_B]);
    expect(result.modelCounts).toEqual({ 'codex-sdk': 2, 'claude-sdk': 1 });
    expect(
      (await readModelsRows(machineId)).find((row) => row.agentHarness === 'codex-sdk')?.models
    ).toEqual(codexModels);
  });

  test('refreshing one harness patches only that row', async () => {
    const { sessionId } = await createTestSession('mm-refresh-one-row');
    const machineId = 'mm-machine-refresh-one-row';
    await t.mutation(api.machines.register, {
      sessionId,
      machineId,
      hostname: 'test-host',
      os: 'darwin',
      availableHarnesses: ['opencode-sdk', 'pi-sdk'],
      availableModels: { 'opencode-sdk': ['old'], 'pi-sdk': ['stable'] },
    });
    const before = await readModelsRows(machineId);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await t.mutation(api.machines.refreshCapabilities, {
      sessionId,
      machineId,
      availableHarnesses: ['opencode-sdk', 'pi-sdk'],
      availableModels: { 'opencode-sdk': ['new'], 'pi-sdk': ['stable'] },
    });
    const after = await readModelsRows(machineId);
    const beforePi = before.find((row) => row.agentHarness === 'pi-sdk')!;
    const afterPi = after.find((row) => row.agentHarness === 'pi-sdk')!;
    expect(after.find((row) => row.agentHarness === 'opencode-sdk')?.models).toEqual(['new']);
    expect(afterPi._id).toBe(beforePi._id);
    expect(afterPi.updatedAt).toBe(beforePi.updatedAt);
  });

  test('old-row fallback serves the catalogue and refresh lazily migrates it', async () => {
    const { sessionId } = await createTestSession('mm-old-row-fallback');
    const machineId = 'mm-machine-old-row-fallback';
    await t.mutation(api.machines.register, {
      sessionId,
      machineId,
      hostname: 'test-host',
      os: 'darwin',
      availableHarnesses: ['opencode-sdk'],
    });
    const legacyModels = { 'opencode-sdk': ['legacy/model'], 'pi-sdk': [] };
    await t.run((ctx) =>
      ctx.db.insert('chatroom_machineAvailableModels', {
        machineId,
        availableModels: legacyModels,
        updatedAt: 42,
      })
    );
    await expect(t.query(api.machines.getMachineModels, { sessionId, machineId })).resolves.toEqual(
      { availableModels: legacyModels }
    );
    await t.mutation(api.machines.refreshCapabilities, {
      sessionId,
      machineId,
      availableHarnesses: ['opencode-sdk'],
      availableModels: { 'opencode-sdk': ['fresh/model'], 'pi-sdk': [] },
    });
    const old = await t.run((ctx) =>
      ctx.db
        .query('chatroom_machineAvailableModels')
        .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
        .first()
    );
    expect(old).toBeNull();
    expect(
      Object.fromEntries(
        (await readModelsRows(machineId)).map((row) => [row.agentHarness, row.models])
      )
    ).toEqual({ 'opencode-sdk': ['fresh/model'], 'pi-sdk': [] });
  });

  test('uninstalling Codex removes the stored codex-sdk entry', async () => {
    const { sessionId } = await createTestSession('mm-codex-uninstall');
    const machineId = 'mm-machine-codex-uninstall';

    await t.mutation(api.machines.register, {
      sessionId,
      machineId,
      hostname: 'test-host',
      os: 'darwin',
      availableHarnesses: ['codex-sdk', 'claude-sdk'],
      availableModels: {
        'codex-sdk': ['openai/gpt-6.1-sol'],
        'claude-sdk': [TEST_MODEL_PROVIDER_A],
      },
    });

    await t.mutation(api.machines.refreshCapabilities, {
      sessionId,
      machineId,
      availableHarnesses: ['claude-sdk'],
      availableModels: { 'claude-sdk': [TEST_MODEL_PROVIDER_A] },
    });

    const served = await t.query(api.machines.getMachineModels, { sessionId, machineId });
    expect(served.availableModels).not.toHaveProperty('codex-sdk');
  });
});

describe('getMachineModels query', () => {
  test('returns models from the models table when a row exists', async () => {
    const { sessionId } = await createTestSession('gmm-new-table');
    const machineId = 'gmm-machine-new-table';
    const models = { 'opencode-sdk': [TEST_MODEL_PROVIDER_A], 'pi-sdk': ['pi-model'] };

    await t.mutation(api.machines.register, {
      sessionId,
      machineId,
      hostname: 'test-host',
      os: 'darwin',
      availableHarnesses: ['opencode-sdk'],
      availableModels: models,
    });

    const result = await t.query(api.machines.getMachineModels, { sessionId, machineId });
    expect(result.availableModels).toEqual(models);
  });

  test('falls back to the deprecated capabilities field when the models row is absent', async () => {
    const { sessionId } = await createTestSession('gmm-legacy-fallback');
    const machineId = 'gmm-machine-legacy-fallback';
    const models = { 'opencode-sdk': ['provider/legacy-model'] };

    // Register without models, then simulate a pre-migration row that still has
    // models on the capabilities row.
    await t.mutation(api.machines.register, {
      sessionId,
      machineId,
      hostname: 'test-host',
      os: 'darwin',
      availableHarnesses: ['opencode-sdk'],
    });
    await t.run(async (ctx) => {
      const capabilities = await ctx.db
        .query('chatroom_machineCapabilities')
        .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
        .first();
      await ctx.db.patch(capabilities!._id, { availableModels: models });
    });

    const result = await t.query(api.machines.getMachineModels, { sessionId, machineId });
    expect(result.availableModels).toEqual(models);
  });

  test('does not read the legacy models field on the machine parent row', async () => {
    const { sessionId } = await createTestSession('gmm-machine-parent-field');
    const machineId = 'gmm-machine-parent-field';
    const models = { 'opencode-sdk': ['provider/legacy-model'] };

    await t.mutation(api.machines.register, {
      sessionId,
      machineId,
      hostname: 'test-host',
      os: 'darwin',
      availableHarnesses: ['opencode-sdk'],
    });

    // Manually patch the legacy field on chatroom_machines to simulate a
    // pre-migration machine that has models on the parent row only.
    await t.run(async (ctx) => {
      const machine = await ctx.db
        .query('chatroom_machines')
        .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
        .first();
      await ctx.db.patch('chatroom_machines', machine!._id, { availableModels: models });
    });

    const result = await t.query(api.machines.getMachineModels, { sessionId, machineId });
    // The legacy parent field is migration input only and is not read at runtime.
    expect(result.availableModels).toEqual({});
  });

  test('returns empty object when machine has no models in either location', async () => {
    const { sessionId } = await createTestSession('gmm-empty');
    const machineId = 'gmm-machine-empty';

    await t.mutation(api.machines.register, {
      sessionId,
      machineId,
      hostname: 'test-host',
      os: 'darwin',
      availableHarnesses: ['opencode-sdk'],
      // No availableModels
    });

    const result = await t.query(api.machines.getMachineModels, { sessionId, machineId });
    expect(result.availableModels).toEqual({});
  });

  test('returns empty object when sessionId is unauthenticated', async () => {
    const result = await t.query(api.machines.getMachineModels, {
      sessionId: 'not-a-real-session' as SessionId,
      machineId: 'any-machine',
    });
    expect(result.availableModels).toEqual({});
  });

  test('listMachines returns exactly the slim machine shape', async () => {
    const { sessionId } = await createTestSession('gmm-list-slim');
    const machineId = 'gmm-machine-list-slim';
    const harnessVersions = { 'opencode-sdk': { version: '1.2.3', major: 1 } };

    await t.mutation(api.machines.register, {
      sessionId,
      machineId,
      hostname: 'test-host',
      os: 'darwin',
      availableHarnesses: ['opencode-sdk'],
      harnessVersions,
      availableModels: { 'opencode-sdk': [TEST_MODEL_PROVIDER_A] },
    });
    await t.mutation(api.machines.setMachineAlias, { sessionId, machineId, alias: 'slim-box' });

    const list = await t.query(api.machines.listMachines, { sessionId });
    const m = list.machines.find((x) => x.machineId === machineId);
    expect(m).toEqual({
      machineId,
      hostname: 'test-host',
      alias: 'slim-box',
      os: 'darwin',
      availableHarnesses: ['opencode-sdk'],
      harnessVersions,
      registeredAt: expect.any(Number),
    });
  });
});
