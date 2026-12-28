/**
 * Get Agent Config for Start — Integration Tests
 *
 * Tests the use case that returns form defaults for the "Start Agent" dialog,
 * resolving from teamConfig → machineConfig fallback.
 */

import { describe, expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { getAgentConfigForStart } from '../../src/domain/usecase/agent/get-agent-config-for-start';
import { t } from '../../test.setup';
import {
  createDuoTeamChatroom,
  createTestSession,
  registerMachineWithDaemon,
  setupRemoteAgentConfig,
} from '../helpers/integration';
import { TEST_MODEL_OPENCODE, TEST_MODEL_OPENCODE_LEGACY } from '../helpers/test-models';

async function getOwnerUserId(chatroomId: Id<'chatroom_rooms'>) {
  return t.run(async (ctx) => {
    const room = await ctx.db.get('chatroom_rooms', chatroomId);
    return room!.ownerId;
  });
}

// ─── No defaults ──────────────────────────────────────────────────────────────

describe('getAgentConfigForStart — no defaults', () => {
  test('returns empty defaults when no preference/config exists', async () => {
    const { sessionId } = await createTestSession('test-gacfs-empty-1');
    const machineId = 'machine-gacfs-empty-1';
    await registerMachineWithDaemon(sessionId as any, machineId);
    const chatroomId = await createDuoTeamChatroom(sessionId as any);
    const ownerId = await getOwnerUserId(chatroomId);

    const result = await t.run(async (ctx) => {
      return getAgentConfigForStart(ctx, {
        chatroomId,
        role: 'builder',
        userId: ownerId,
      });
    });

    expect(result).not.toBeNull();
    expect(result!.role).toBe('builder');
    expect(result!.defaults).toEqual({});
    expect(result!.connectedMachines).toHaveLength(1);
    expect(result!.connectedMachines[0].hostname).toBe('test-host');
  });

  test('includes registered machines without requiring daemon connectivity', async () => {
    const { sessionId } = await createTestSession('test-gacfs-conn-1');
    const chatroomId = await createDuoTeamChatroom(sessionId as any);
    const ownerId = await getOwnerUserId(chatroomId);

    // Register machine but DON'T connect daemon
    await t.mutation(api.machines.register, {
      sessionId: sessionId as any,
      machineId: 'machine-gacfs-disconnected',
      hostname: 'disconnected-host',
      os: 'darwin',
      availableHarnesses: ['opencode-sdk'],
      availableModels: { 'opencode-sdk': [TEST_MODEL_OPENCODE] },
    });

    const result = await t.run(async (ctx) => {
      return getAgentConfigForStart(ctx, {
        chatroomId,
        role: 'builder',
        userId: ownerId,
      });
    });

    expect(result!.connectedMachines).toHaveLength(1);
    expect(result!.connectedMachines[0].hostname).toBe('disconnected-host');
  });
});

// ─── Team config fallback ─────────────────────────────────────────────────────

describe('getAgentConfigForStart — team config fallback', () => {
  test('falls back to team config when no preference exists', async () => {
    const { sessionId } = await createTestSession('test-gacfs-team-1');
    const machineId = 'machine-gacfs-team-1';
    await registerMachineWithDaemon(sessionId as any, machineId);
    const chatroomId = await createDuoTeamChatroom(sessionId as any);
    const ownerId = await getOwnerUserId(chatroomId);

    // Start agent to create team config (no preference saved)
    await setupRemoteAgentConfig(sessionId as any, chatroomId, machineId, 'builder');

    const result = await t.run(async (ctx) => {
      return getAgentConfigForStart(ctx, {
        chatroomId,
        role: 'builder',
        userId: ownerId,
      });
    });

    expect(result!.defaults.machineId).toBe(machineId);
    expect(result!.defaults.agentHarness).toBe('opencode-sdk');
    expect(result!.defaults.model).toBe(TEST_MODEL_OPENCODE_LEGACY);
    expect(result!.defaults.workingDir).toBe('/test/workspace');
  });
});

// ─── Access control ───────────────────────────────────────────────────────────

describe('getAgentConfigForStart — access control', () => {
  test('returns null for non-owner', async () => {
    const { sessionId: ownerSession } = await createTestSession('test-gacfs-access-1');
    const chatroomId = await createDuoTeamChatroom(ownerSession as any);

    await createTestSession('test-gacfs-access-2');

    const result = await t.run(async (ctx) => {
      const room = await ctx.db.get('chatroom_rooms', chatroomId);
      const users = await ctx.db.query('users').collect();
      const nonOwner = users.find((u) => u._id !== room!.ownerId);
      if (!nonOwner) return 'skip';
      return getAgentConfigForStart(ctx, {
        chatroomId,
        role: 'builder',
        userId: nonOwner._id,
      });
    });

    if (result === 'skip') return;
    expect(result).toBeNull();
  });
});

// ─── Machine models ─────────────────────────────────────────────────────────

describe('getAgentConfigForStart — machine models', () => {
  test('returns models from the models table', async () => {
    const { sessionId } = await createTestSession('test-gacfs-models-1');
    const chatroomId = await createDuoTeamChatroom(sessionId as any);
    const ownerId = await getOwnerUserId(chatroomId);
    const machineId = 'machine-gacfs-models-1';
    const models = { 'opencode-sdk': [TEST_MODEL_OPENCODE] };

    await t.mutation(api.machines.register, {
      sessionId: sessionId as any,
      machineId,
      hostname: 'models-host',
      os: 'darwin',
      availableHarnesses: ['opencode-sdk'],
      availableModels: models,
    });

    const result = await t.run(async (ctx) =>
      getAgentConfigForStart(ctx, { chatroomId, role: 'builder', userId: ownerId })
    );

    const machine = result!.connectedMachines.find((m) => m.machineId === machineId);
    expect(machine!.availableModels).toEqual(models);
  });

  test('offers deepseek-sdk beside the other reported harnesses', async () => {
    const { sessionId } = await createTestSession('test-gacfs-models-3');
    const chatroomId = await createDuoTeamChatroom(sessionId as any);
    const ownerId = await getOwnerUserId(chatroomId);
    const machineId = 'machine-gacfs-models-3';
    const models = {
      'deepseek-sdk': ['deepseek-official/deepseek-flash'],
      'cursor-sdk': ['cursor/composer-2.5'],
    };

    await t.mutation(api.machines.register, {
      sessionId: sessionId as any,
      machineId,
      hostname: 'deepseek-host',
      os: 'darwin',
      availableHarnesses: ['deepseek-sdk', 'cursor-sdk'],
      availableModels: models,
    });

    const result = await t.run(async (ctx) =>
      getAgentConfigForStart(ctx, { chatroomId, role: 'builder', userId: ownerId })
    );

    const machine = result!.connectedMachines.find((m) => m.machineId === machineId);
    expect(machine!.availableHarnesses).toEqual(['deepseek-sdk', 'cursor-sdk']);
    expect(machine!.availableModels).toEqual(models);
  });

  test('falls back to the deprecated capabilities field when the models row is absent', async () => {
    const { sessionId } = await createTestSession('test-gacfs-models-2');
    const chatroomId = await createDuoTeamChatroom(sessionId as any);
    const ownerId = await getOwnerUserId(chatroomId);
    const machineId = 'machine-gacfs-models-2';
    const legacyModels = { 'opencode-sdk': ['provider/legacy-model'] };

    await t.mutation(api.machines.register, {
      sessionId: sessionId as any,
      machineId,
      hostname: 'legacy-models-host',
      os: 'darwin',
      availableHarnesses: ['opencode-sdk'],
    });
    await t.run(async (ctx) => {
      const capabilities = await ctx.db
        .query('chatroom_machineCapabilities')
        .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
        .first();
      await ctx.db.patch(capabilities!._id, { availableModels: legacyModels });
    });

    const result = await t.run(async (ctx) =>
      getAgentConfigForStart(ctx, { chatroomId, role: 'builder', userId: ownerId })
    );

    const machine = result!.connectedMachines.find((m) => m.machineId === machineId);
    expect(machine!.availableModels).toEqual(legacyModels);
  });
});
