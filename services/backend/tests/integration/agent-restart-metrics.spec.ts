/**
 * Agent Restart Metrics — Integration Tests
 *
 * Verifies that `getAgentRestartMetrics` returns correct hourly restart counts
 * across all three scope modes: machine-wide, per-chatroom, and per-workspace.
 */

import { expect, test } from 'vitest';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { AgentStartReasonCode } from '../../src/domain/entities/agent';
import { recordAgentSpawnedState } from '../../src/domain/usecase/agent/record-agent-spawned-state';
import { startAgent } from '../../src/domain/usecase/agent/start-agent';
import { t } from '../../test.setup';
import {
  createBuilderEntryDuoChatroom,
  createTestSession,
  registerMachineWithDaemon,
} from '../helpers/integration';

// ─── Helpers ─────────────────────────────────────────────────────────────────

async function setupAgentAndSeedMetrics(opts: {
  chatroomId: Id<'chatroom_rooms'>;
  machineId: string;
  role: string;
  model: string;
  workingDir: string;
  startCount: number;
}) {
  const { chatroomId, machineId, role, model, workingDir, startCount } = opts;

  // Ensure agent config exists
  await t.run(async (ctx) => {
    const machine = await ctx.db
      .query('chatroom_machines')
      .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
      .first();
    const user = await ctx.db.query('users').first();
    return startAgent(
      ctx,
      {
        machineId,
        chatroomId,
        role,
        userId: user!._id,
        model,
        agentHarness: 'opencode-sdk',
        workingDir,
        reason: AgentStartReasonCode.USER_MANUAL_SPAWN,
      },
      machine!
    );
  });

  // Record N agent starts through the current daemon-spawn projection path.
  for (let i = 0; i < startCount; i++) {
    await recordStart({
      chatroomId,
      machineId,
      role,
      pid: 10000 + i,
      emittedAt: 1_000 + i,
      revisionKey: `spawn-setup-${i}`,
    });
  }
}

/**
 * Records one spawn through the current writer shape: the seeded launch
 * snapshot is the exact document, and its binding is the pinned version.
 * Each write carries a strictly increasing observation time so the row's
 * stale guard admits it and the restart metric counts only applied writes.
 */
async function recordStart(opts: {
  chatroomId: Id<'chatroom_rooms'>;
  machineId: string;
  role: string;
  pid: number;
  model?: string;
  emittedAt: number;
  revisionKey: string;
}) {
  await t.run(async (ctx) => {
    const rows = await ctx.db
      .query('chatroom_agentLastSentLaunchRequests')
      .withIndex('by_chatroom_role', (q) =>
        q.eq('chatroomId', opts.chatroomId).eq('role', opts.role)
      )
      .collect();
    const launchRequest = rows.sort((a, b) => b.requestedAt - a.requestedAt)[0];
    if (!launchRequest) throw new Error('missing launch snapshot');
    await recordAgentSpawnedState(ctx, {
      chatroomId: opts.chatroomId,
      machineId: opts.machineId,
      role: opts.role,
      pid: opts.pid,
      revisionKey: opts.revisionKey,
      emittedAt: opts.emittedAt,
      configuration: {
        agentHarness: launchRequest.agentHarness,
        model: opts.model ?? launchRequest.model,
        workingDir: launchRequest.workingDir,
        binding: {
          snapshotId: launchRequest._id,
          requestId: launchRequest.requestId,
          workspaceId: launchRequest.workspaceId ?? null,
        },
      },
      launchRequest,
    });
  });
}

// ─── Test 1: machine-wide scope returns aggregated counts ─────────────────────

test('getAgentRestartMetrics machine-wide scope returns hourly restart counts', async () => {
  const { sessionId } = await createTestSession('metrics-q-machine-1');
  const chatroomId = await createBuilderEntryDuoChatroom(sessionId);
  const machineId = 'machine-mq-1';
  await registerMachineWithDaemon(sessionId, machineId);

  await setupAgentAndSeedMetrics({
    chatroomId,
    machineId,
    role: 'builder',
    model: 'test-model-a',
    workingDir: '/test/workspace',
    startCount: 3,
  });

  const now = Date.now();
  const result = await t.query(api.machines.getAgentRestartMetrics, {
    sessionId,
    machineId,
    role: 'builder',
    startTime: now - 24 * 3_600_000,
    endTime: now,
  });

  // Should have exactly 1 hour bucket (all starts happened in the same hour)
  expect(result.length).toBe(1);
  expect(result[0].byHarnessModel['opencode-sdk/test-model-a']).toBe(3);
});

// ─── Test 2: per-chatroom scope filters correctly ─────────────────────────────

test("getAgentRestartMetrics chatroomId scope returns only that chatroom's data", async () => {
  const { sessionId } = await createTestSession('metrics-q-chatroom-1');
  const chatroomId = await createBuilderEntryDuoChatroom(sessionId);
  const chatroomId2 = await createBuilderEntryDuoChatroom(sessionId);
  const machineId = 'machine-cq-1';
  await registerMachineWithDaemon(sessionId, machineId);

  // Seed 2 starts in chatroom 1
  await setupAgentAndSeedMetrics({
    chatroomId,
    machineId,
    role: 'builder',
    model: 'model-x',
    workingDir: '/test/ws',
    startCount: 2,
  });

  // Also need agent config for chatroom2
  await t.run(async (ctx) => {
    const machine = await ctx.db
      .query('chatroom_machines')
      .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
      .first();
    const user = await ctx.db.query('users').first();
    return startAgent(
      ctx,
      {
        machineId,
        chatroomId: chatroomId2,
        role: 'builder',
        userId: user!._id,
        model: 'model-x',
        agentHarness: 'opencode-sdk',
        workingDir: '/test/ws',
        reason: AgentStartReasonCode.USER_MANUAL_SPAWN,
      },
      machine!
    );
  });

  // Seed 5 starts in chatroom 2
  for (let i = 0; i < 5; i++) {
    await recordStart({
      machineId,
      chatroomId: chatroomId2,
      role: 'builder',
      pid: 20000 + i,
      model: 'model-x',
      emittedAt: 2_000 + i,
      revisionKey: `spawn-chatroom-2-${i}`,
    });
  }

  const now = Date.now();
  // Query scoped to chatroom 1
  const result = await t.query(api.machines.getAgentRestartMetrics, {
    sessionId,
    machineId,
    role: 'builder',
    chatroomId,
    startTime: now - 24 * 3_600_000,
    endTime: now,
  });

  expect(result.length).toBe(1);
  expect(result[0].byHarnessModel['opencode-sdk/model-x']).toBe(2); // only chatroom 1's data

  // Query scoped to chatroom 2 — should have 5
  const result2 = await t.query(api.machines.getAgentRestartMetrics, {
    sessionId,
    machineId,
    role: 'builder',
    chatroomId: chatroomId2,
    startTime: now - 24 * 3_600_000,
    endTime: now,
  });

  expect(result2.length).toBe(1);
  expect(result2[0].byHarnessModel['opencode-sdk/model-x']).toBe(5);
});

// ─── Test 3: workspace scope (workingDir) filters correctly ───────────────────

test('getAgentRestartMetrics workingDir scope filters to that workspace', async () => {
  const { sessionId } = await createTestSession('metrics-q-workspace-1');
  const chatroomId = await createBuilderEntryDuoChatroom(sessionId);
  const machineId = 'machine-wq-1';
  await registerMachineWithDaemon(sessionId, machineId);

  await setupAgentAndSeedMetrics({
    chatroomId,
    machineId,
    role: 'builder',
    model: 'model-ws',
    workingDir: '/workspace/projectA',
    startCount: 4,
  });

  const now = Date.now();
  // Query with correct workingDir
  const result = await t.query(api.machines.getAgentRestartMetrics, {
    sessionId,
    machineId,
    role: 'builder',
    workingDir: '/workspace/projectA',
    startTime: now - 24 * 3_600_000,
    endTime: now,
  });

  expect(result.length).toBe(1);
  expect(result[0].byHarnessModel['opencode-sdk/model-ws']).toBe(4);

  // Query with different workingDir — should return empty
  const resultOther = await t.query(api.machines.getAgentRestartMetrics, {
    sessionId,
    machineId,
    role: 'builder',
    workingDir: '/workspace/projectB',
    startTime: now - 24 * 3_600_000,
    endTime: now,
  });

  expect(resultOther.length).toBe(0);
});

// ─── Test 4: multiple models in same hour create separate byHarnessModel entries

test('getAgentRestartMetrics groups multiple models within the same hour', async () => {
  const { sessionId } = await createTestSession('metrics-q-multimodel-1');
  const chatroomId = await createBuilderEntryDuoChatroom(sessionId);
  const machineId = 'machine-mm-1';
  await registerMachineWithDaemon(sessionId, machineId);

  // Setup agent config once (shared workingDir)
  await t.run(async (ctx) => {
    const machine = await ctx.db
      .query('chatroom_machines')
      .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
      .first();
    const user = await ctx.db.query('users').first();
    return startAgent(
      ctx,
      {
        machineId,
        chatroomId,
        role: 'builder',
        userId: user!._id,
        model: 'model-alpha',
        agentHarness: 'opencode-sdk',
        workingDir: '/test/ws',
        reason: AgentStartReasonCode.USER_MANUAL_SPAWN,
      },
      machine!
    );
  });

  // 2 starts with model-alpha
  for (let i = 0; i < 2; i++) {
    await recordStart({
      machineId,
      chatroomId,
      role: 'builder',
      pid: 30000 + i,
      model: 'model-alpha',
      emittedAt: 3_000 + i,
      revisionKey: `spawn-alpha-${i}`,
    });
  }

  // Seed the matching snapshot version for model-beta before writing its facts.
  await t.run(async (ctx) => {
    const machine = await ctx.db
      .query('chatroom_machines')
      .withIndex('by_machineId', (q) => q.eq('machineId', machineId))
      .first();
    const user = await ctx.db.query('users').first();
    return startAgent(
      ctx,
      {
        machineId,
        chatroomId,
        role: 'builder',
        userId: user!._id,
        model: 'model-beta',
        agentHarness: 'opencode-sdk',
        workingDir: '/test/ws',
        reason: AgentStartReasonCode.USER_MANUAL_SPAWN,
      },
      machine!
    );
  });

  // 3 starts with model-beta
  for (let i = 0; i < 3; i++) {
    await recordStart({
      machineId,
      chatroomId,
      role: 'builder',
      pid: 40000 + i,
      model: 'model-beta',
      emittedAt: 4_000 + i,
      revisionKey: `spawn-beta-${i}`,
    });
  }

  const now = Date.now();
  const result = await t.query(api.machines.getAgentRestartMetrics, {
    sessionId,
    machineId,
    role: 'builder',
    startTime: now - 24 * 3_600_000,
    endTime: now,
  });

  expect(result.length).toBe(1);
  expect(result[0].byHarnessModel['opencode-sdk/model-alpha']).toBe(2);
  expect(result[0].byHarnessModel['opencode-sdk/model-beta']).toBe(3);
});

// ─── Test 5: range cap at 720 hours (30 days) ────────────────────────────────

test('getAgentRestartMetrics caps range at 720h and returns empty when no data', async () => {
  const { sessionId } = await createTestSession('metrics-q-cap-1');
  const machineId = 'machine-cap-1';
  await registerMachineWithDaemon(sessionId, machineId);

  const now = Date.now();
  // No data seeded; range exceeds 720h — should be capped
  const result = await t.query(api.machines.getAgentRestartMetrics, {
    sessionId,
    machineId,
    role: 'builder',
    startTime: now - 9999 * 3_600_000,
    endTime: now,
  });

  // No metric rows = empty array
  expect(result).toEqual([]);
});
