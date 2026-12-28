import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { AGENT_LIFECYCLE_OPERATION_TIMEOUT_MS } from '@workspace/backend/config/reliability.js';
import type { LaunchBinding } from '@workspace/backend/convex/validators/agent_lifecycle_fact.js';
import {
  AgentStartReasonCode,
  DaemonStartReasonCode,
} from '@workspace/backend/src/domain/entities/agent.js';
import { getFunctionName } from 'convex/server';
import { describe, expect, test, vi, beforeEach, afterEach } from 'vitest';

import {
  AGENT_LIVENESS_SWEEP_INTERVAL_MS,
  AgentProcessManager,
  type AgentProcessManagerDeps,
  type EnsureRunningOpts,
  STOPPING_TIMEOUT_MS,
} from './agent-process-manager.js';
import { type Id } from '../../../../api.js';
import {
  antigravityFixtureEnv,
  createAntigravityFixtureSpawn,
  type AntigravityFixtureSpawn,
} from '../../../../testing/antigravity-sidecar-fixture.js';
import type { AgentLifecycleFact } from '../../../domain/entities/agent-lifecycle-fact.js';
import { createSpawnPrompt } from '../../../domain/entities/spawn-prompt.js';
import {
  createRestartOrchestratorInFlight,
  runRestartOrchestrator,
} from '../../../domain/usecase/restart-orchestrator.js';
import { createRestartOrchestratorDeps } from '../../../entry/bridge/restart-orchestrator-bridge.js';
import { NATIVE_DIRECT_HARNESS_NAMES } from '../../../infrastructure/local/harness/bound-harness-registry.js';
import { AntigravitySdkAgentService } from '../../../infrastructure/local/harness/services/antigravity-sdk/index.js';
import { DeepseekSdkAgentService } from '../../../infrastructure/local/harness/services/deepseek-sdk/index.js';
import type {
  RemoteAgentService,
  SpawnOptions,
  SpawnResult,
} from '../../../infrastructure/local/harness/services/remote-agent-service.js';
import { untrackChildPid } from '../../../infrastructure/local/process/orphan-process-tracker.js';
import {
  createAgentLifecycleOutboxRegistry,
  agentLifecycleKey,
} from '../../../infrastructure/outbox/agent-lifecycle-outbox.js';
import { createAgentLifecycleSend } from '../../../infrastructure/outbox/agent-lifecycle-send.js';

type NativeSdkHarness = (typeof NATIVE_DIRECT_HARNESS_NAMES)[number];

vi.mock('../../../infrastructure/local/process/orphan-process-tracker.js', () => ({
  trackChildPid: vi.fn(),
  untrackChildPid: vi.fn(),
}));

// ─── Helpers ────────────────────────────────────────────────────────────────

const CHATROOM_ID = 'test-chatroom';
const ROLE = 'builder';
const PID = 42;
const LAUNCH_BINDING: LaunchBinding = {
  snapshotId: 'snapshot-manager-fixture' as Id<'chatroom_agentLastSentLaunchRequests'>,
  requestId: 'request-manager-fixture',
  workspaceId: 'workspace-manager-fixture' as Id<'chatroom_workspaces'>,
};

function createLivenessAwareProcessKill() {
  const deadPids = new Set<number>();
  const unkillablePids = new Set<number>();
  const kill = vi.fn((pid: number, signal?: number | string) => {
    // A negative pid addresses the process group, so the group's signal kills its member pid.
    const target = Math.abs(pid);
    if (signal === 0) {
      if (deadPids.has(target)) throw new Error('ESRCH');
      return;
    }
    if (unkillablePids.has(target)) return;
    if (signal === 'SIGTERM' || signal === 'SIGKILL') deadPids.add(target);
  });
  const markAlive = (pid: number) => deadPids.delete(pid);
  const markDead = (pid: number) => deadPids.add(pid);
  /** Model a process that ignores SIGTERM and SIGKILL, so it survives a force-kill. */
  const markUnkillable = (pid: number) => unkillablePids.add(pid);
  return {
    kill: Object.assign(kill, { markAlive, markDead, markUnkillable }),
    markAlive,
    markDead,
    markUnkillable,
  };
}

/** Marks the fake process for `pid` as one that survives every kill signal. */
function markUnkillable(deps: AgentProcessManagerDeps, pid: number): void {
  (
    deps.processes.kill as typeof deps.processes.kill & {
      markUnkillable: (pid: number) => void;
    }
  ).markUnkillable(pid);
}

function createMockService() {
  return {
    id: 'opencode-sdk',
    displayName: 'OpenCode',
    command: 'opencode',
    isInstalled: vi.fn().mockResolvedValue(true),
    getVersion: vi.fn().mockResolvedValue({ version: '1.0.0', major: 1 }),
    listModels: vi.fn().mockResolvedValue([]),
    spawn: vi.fn().mockResolvedValue({
      pid: PID,
      onExit: vi.fn(),
      onOutput: vi.fn(),
      onAgentEnd: vi.fn(),
    }),
    stop: vi.fn().mockResolvedValue(undefined),
    isAlive: vi.fn().mockReturnValue(false),
    getTrackedProcesses: vi.fn().mockReturnValue([]),
    untrack: vi.fn(),
  };
}

function mockBackendMutation(defaultResult: Record<string, unknown> = {}) {
  return vi.fn().mockImplementation((endpoint: unknown, args?: Record<string, unknown>) => {
    if (
      args &&
      'sessionId' in args &&
      'machineId' in args &&
      'chatroomId' in args &&
      'role' in args &&
      !('action' in args) &&
      !('pid' in args) &&
      !('fact' in args)
    ) {
      return Promise.resolve({
        allowed: true,
        binding: LAUNCH_BINDING,
      });
    }
    return Promise.resolve(defaultResult);
  });
}

function createDeps(overrides?: Partial<AgentProcessManagerDeps>): AgentProcessManagerDeps {
  const liveness = createLivenessAwareProcessKill();
  const mockService = createMockService();
  mockService.stop.mockImplementation(async (pid: number) => {
    liveness.markDead(pid);
  });
  mockService.spawn.mockImplementation(async () => {
    liveness.markAlive(PID);
    return { pid: PID, onExit: vi.fn(), onOutput: vi.fn(), onAgentEnd: vi.fn() };
  });
  return {
    logEvent: vi.fn().mockResolvedValue(undefined),
    agentServices: new Map([['opencode-sdk', mockService]]),
    backend: {
      query: vi.fn().mockResolvedValue({
        prompt: true,
        rolePrompt: 'You are a builder',
        initialMessage: 'Start working',
      }),
      mutation: mockBackendMutation(),
    },
    lifecycleOutbox: { enqueue: vi.fn().mockResolvedValue({ success: true }) },
    sessionId: 'test-session',
    machineId: 'test-machine',
    processes: { kill: liveness.kill },
    clock: {
      delay: vi.fn().mockResolvedValue(undefined),
      now: vi.fn().mockReturnValue(Date.now()),
    },
    fs: {
      stat: vi.fn().mockResolvedValue({ isDirectory: () => true }),
    },
    persistence: {
      persistAgentPid: vi.fn(),
      clearAgentPid: vi.fn(),
      listAgentEntries: vi.fn().mockResolvedValue([]),
    },
    spawning: {
      shouldAllowSpawn: vi.fn().mockReturnValue({ allowed: true }),
      wouldAllowSpawn: vi.fn().mockReturnValue({ allowed: true }),
    },
    convexUrl: 'http://test:3210',
    ...overrides,
  };
}

async function triggerAgentEnd(manager: AgentProcessManager, cb: () => void): Promise<void> {
  cb();
  await manager.whenTurnEndsIdle();
}

function createOpts(overrides?: Partial<EnsureRunningOpts>): EnsureRunningOpts {
  return {
    chatroomId: CHATROOM_ID,
    role: ROLE,
    agentHarness: 'opencode-sdk',
    model: 'gpt-4',
    workingDir: '/tmp/test',
    reason: AgentStartReasonCode.USER_START,
    wantResume: true,
    ...overrides,
  };
}

function getMutationCallsByArgs(
  deps: AgentProcessManagerDeps,
  match: (args: Record<string, unknown>) => boolean
): Record<string, unknown>[] {
  return (deps.backend.mutation as ReturnType<typeof vi.fn>).mock.calls
    .map((call: unknown[]) => call[1] as Record<string, unknown>)
    .filter(match);
}

function getLogEventCallsByArgs(
  deps: AgentProcessManagerDeps,
  match: (args: Record<string, unknown>) => boolean
): Record<string, unknown>[] {
  return (deps.logEvent as ReturnType<typeof vi.fn>).mock.calls
    .map((call: unknown[]) => call[0] as Record<string, unknown>)
    .filter(match);
}

/** Shared native SDK harness setup — behavior under test is harness-agnostic in AgentProcessManager. */
function createNativeSdkService(harness: NativeSdkHarness) {
  const resumeTurn = vi.fn().mockResolvedValue(undefined);
  const onAgentEndRegistrar = vi.fn();
  const service = {
    ...createMockService(),
    id: harness,
    resumeTurn,
    spawn: vi.fn().mockResolvedValue({
      pid: PID,
      harnessSessionId: `sess-${harness}-1`,
      onExit: vi.fn(),
      onOutput: vi.fn(),
      onAgentEnd: onAgentEndRegistrar,
    }),
  };
  return { service, resumeTurn, onAgentEndRegistrar };
}

function promptRecordMutations(
  deps: AgentProcessManagerDeps,
  endpoint: 'writeSystemPrompt' | 'writeDeliveredPrompt'
): Record<string, unknown>[] {
  return (deps.backend.mutation as ReturnType<typeof vi.fn>).mock.calls
    .filter(([fn]) => getFunctionName(fn as never) === `promptRecords:${endpoint}`)
    .map(([, args]) => args as Record<string, unknown>);
}

function depsWithCapture(): AgentProcessManagerDeps {
  return createDeps({
    backend: {
      mutation: mockBackendMutation(),
      query: vi.fn().mockResolvedValue({
        prompt: true,
        rolePrompt: 'You are a builder',
        initialMessage: 'Start working',
        promptSnapshotsEnabled: true,
      }),
    },
  });
}

/** Launch A captures a system prompt through a cursor-sdk adapter that reports what it applied. */
async function setupSystemCapture(opts: Partial<EnsureRunningOpts> = {}): Promise<{
  deps: AgentProcessManagerDeps;
  manager: AgentProcessManager;
  service: ReturnType<typeof createNativeSdkService>['service'];
}> {
  const { service } = createNativeSdkService('cursor-sdk');
  service.spawn.mockImplementation(async (options: SpawnOptions) => {
    options.onSystemPromptObserved?.({
      observedAt: 111,
      body: { kind: 'dedicated_system', text: options.systemPrompt },
    });
    return {
      pid: PID,
      harnessSessionId: 'sess-cursor-1',
      onExit: vi.fn(),
      onOutput: vi.fn(),
    } satisfies SpawnResult;
  });
  const deps = depsWithCapture();
  deps.agentServices = new Map([['cursor-sdk', service]]);
  const manager = new AgentProcessManager(deps);
  await manager.ensureRunning(createOpts({ agentHarness: 'cursor-sdk', ...opts }));
  return { deps, manager, service };
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe('AgentProcessManager', () => {
  let deps: AgentProcessManagerDeps;
  let manager: AgentProcessManager;

  beforeEach(() => {
    vi.clearAllMocks();
    deps = createDeps();
    manager = new AgentProcessManager(deps);
  });

  test('role reset removes the slot without emitting session loss', async () => {
    const onSessionLost = vi.fn();
    manager.subscribeAgentSessionLost(onSessionLost);
    await manager.ensureRunning(createOpts());

    await manager.reset({ scope: 'chatroom-role', chatroomId: CHATROOM_ID, role: ROLE });

    expect(onSessionLost).not.toHaveBeenCalled();
    expect(manager.getSlot(CHATROOM_ID, ROLE)).toBeUndefined();
  });

  test('strict stop discovery succeeds after a role reset (marked team-switch proof)', async () => {
    await manager.ensureRunning(createOpts());
    const captured = await manager.discoverStopTargets(CHATROOM_ID, { failureMode: 'strict' });
    expect(captured).toHaveLength(1);

    await manager.reset({ scope: 'chatroom-role', chatroomId: CHATROOM_ID, role: ROLE });

    // The marked team-switch proof runs strict discovery after the role stop:
    // a reset role leaves no slot for discovery to reject.
    await expect(
      manager.discoverStopTargets(CHATROOM_ID, { failureMode: 'strict' })
    ).resolves.toEqual([]);
  });

  test('strict stop discovery ignores a slot whose process exited naturally', async () => {
    type SpawnExitCallback = Parameters<NonNullable<SpawnResult['onExit']>>[0];
    let onExit: SpawnExitCallback | undefined;
    const service = {
      ...createMockService(),
      id: 'opencode-sdk',
      spawn: vi.fn().mockResolvedValue({
        pid: PID,
        harnessSessionId: 'sess-exit-1',
        onExit: (cb: SpawnExitCallback) => {
          onExit = cb;
        },
        onOutput: vi.fn(),
      }),
    };
    deps.agentServices = new Map([['opencode-sdk', service]]);
    manager = new AgentProcessManager(deps);

    const started = await manager.ensureRunning(createOpts());
    expect(started).toEqual({ success: true, pid: PID, disposition: 'started' });
    expect(manager.getSlot(CHATROOM_ID, ROLE)).toMatchObject({
      state: 'running',
      pid: PID,
      harness: 'opencode-sdk',
      harnessSessionId: 'sess-exit-1',
    });
    expect(onExit).toBeDefined();
    onExit!({
      code: 0,
      signal: null,
      context: { machineId: 'test-machine', chatroomId: CHATROOM_ID, role: ROLE },
    });
    await vi.waitFor(() => {
      expect(manager.getSlot(CHATROOM_ID, ROLE)?.state).toBe('idle');
    });

    // The exit fact identifies the harness of the process that exited.
    const exitedFacts = (deps.lifecycleOutbox.enqueue as ReturnType<typeof vi.fn>).mock.calls
      .map((call: unknown[]) => call[0] as { kind?: string; agentHarness?: string })
      .filter((fact) => fact.kind === 'exited');
    expect(exitedFacts).toHaveLength(1);
    expect(exitedFacts[0]).toMatchObject({ agentHarness: 'opencode-sdk' });

    const exitedSlot = manager.getSlot(CHATROOM_ID, ROLE);
    expect(exitedSlot).toMatchObject({ state: 'idle', pid: undefined });
    expect(exitedSlot?.startedAt).toBeUndefined();

    // A prior natural exit must not poison the next marked team switch.
    await expect(
      manager.discoverStopTargets(CHATROOM_ID, { failureMode: 'strict' })
    ).resolves.toEqual([]);
  });

  test('strict stop discovery captures a stopping slot that still holds a live pid after a denied start', async () => {
    // Real sequence: a failed stop leaves the slot STOPPING with the process
    // alive, then a start whose authorization is denied restores the stopping state
    // without clearing its pid or harness. Strict discovery must still capture
    // that live PID instead of reporting an empty, "verified" target set.
    await manager.ensureRunning(createOpts());
    const service = deps.agentServices.get('opencode-sdk')!;
    vi.mocked(service.stop).mockRejectedValueOnce(new Error('harness stop failed'));
    markUnkillable(deps, PID);
    await manager.stop({ chatroomId: CHATROOM_ID, role: ROLE, reason: 'user.stop', pid: PID });
    expect(manager.getSlot(CHATROOM_ID, ROLE)).toMatchObject({ state: 'stopping', pid: PID });

    (deps.backend.mutation as ReturnType<typeof vi.fn>).mockResolvedValue({
      allowed: false,
      reason: 'stop_in_progress',
    });
    const denied = await manager.ensureRunning(createOpts());
    expect(denied).toEqual({ success: false, error: 'stop_in_progress' });
    expect(manager.getSlot(CHATROOM_ID, ROLE)).toMatchObject({
      state: 'stopping',
      pid: PID,
      harness: 'opencode-sdk',
    });
    expect(service.stop).toHaveBeenCalledTimes(1);
    expect(deps.processes.kill).not.toHaveBeenCalledWith(PID, 'SIGTERM');
    expect(deps.processes.kill).not.toHaveBeenCalledWith(PID, 'SIGKILL');
    expect(deps.lifecycleOutbox.enqueue).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'exited', pid: PID })
    );

    await expect(
      manager.discoverStopTargets(CHATROOM_ID, { failureMode: 'strict' })
    ).resolves.toEqual([
      expect.objectContaining({ chatroomId: CHATROOM_ID, role: ROLE, pid: PID }),
    ]);
  });

  test('strict stop discovery rejects a non-idle slot with a harness and no pid', async () => {
    const service = {
      ...createMockService(),
      id: 'opencode-sdk',
      spawn: vi.fn().mockResolvedValue({
        pid: 0,
        harnessSessionId: 'sess-ambiguous-1',
        onExit: vi.fn(),
        onOutput: vi.fn(),
      }),
    };
    deps.agentServices = new Map([['opencode-sdk', service]]);
    manager = new AgentProcessManager(deps);

    await manager.ensureRunning(createOpts());
    expect(manager.getSlot(CHATROOM_ID, ROLE)).toMatchObject({
      state: 'running',
      harness: 'opencode-sdk',
      pid: 0,
    });

    await expect(
      manager.discoverStopTargets(CHATROOM_ID, { failureMode: 'strict' })
    ).rejects.toThrow(`invalid in-memory stop descriptor for ${ROLE} in room ${CHATROOM_ID}`);
    // Best effort at the same public seam skips the ambiguous descriptor instead.
    await expect(manager.discoverStopTargets(CHATROOM_ID)).resolves.toEqual([]);
  });

  // ── ensureRunning ─────────────────────────────────────────────────────

  describe('ensureRunning', () => {
    test('started subscribers can read the complete running configuration', async () => {
      const harness = 'claude-sdk';
      const { service } = createNativeSdkService(harness);
      deps.agentServices = new Map([[harness, service]]);
      manager = new AgentProcessManager(deps);
      const options = createOpts({
        agentHarness: harness,
        model: 'started-model',
        workingDir: '/workspace/started',
      });
      const observed = Promise.withResolvers<ReturnType<typeof manager.getSlot>>();
      const unsubscribe = manager.subscribeAgentStarted(async (event) => {
        const slot = manager.getSlot(event.chatroomId, event.role);
        observed.resolve(slot ? { ...slot } : undefined);
      });
      try {
        expect(await manager.ensureRunning(options)).toMatchObject({ success: true, pid: PID });
        expect(await observed.promise).toMatchObject({
          state: 'running',
          pid: PID,
          harness,
          model: options.model,
          workingDir: options.workingDir,
        });
      } finally {
        unsubscribe();
      }
    });

    test('an async failing started subscriber logs a warning and does not fail the start', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const assistant = vi.fn(async () => {
        throw new Error('started handler boom');
      });
      const unsubscribe = manager.subscribeAgentStarted(assistant);
      try {
        await expect(manager.ensureRunning(createOpts())).resolves.toMatchObject({
          success: true,
          pid: PID,
        });
        await vi.waitFor(() => expect(warn).toHaveBeenCalled());
        const logged = warn.mock.calls.join('\n');
        expect(logged).toContain('native delivery after start failed');
        expect(logged).toContain('started handler boom');
      } finally {
        unsubscribe();
        warn.mockRestore();
      }
    });

    test('returns after local spawn even when lifecycle sync never settles', async () => {
      const machineId = `test-spawn-outbox-${Date.now()}-${Math.random()}`;
      const registry = createAgentLifecycleOutboxRegistry(
        machineId,
        () => () => new Promise<{ success: true }>(() => {})
      );
      deps = createDeps({
        lifecycleOutbox: {
          enqueue: (fact) => registry.enqueue(agentLifecycleKey(machineId, fact), fact),
        },
      });
      manager = new AgentProcessManager(deps);

      const result = await manager.ensureRunning(createOpts());

      expect(result).toEqual({
        success: true,
        pid: PID,
        disposition: 'started',
      });
      expect(manager.getSlot(CHATROOM_ID, ROLE)?.state).toBe('running');
      await registry.stopAll();
    });

    test('forwards the authorized launch configuration through spawn and the durable outbox', async () => {
      const machineId = `test-launch-binding-${Date.now()}-${Math.random()}`;
      const { service } = createNativeSdkService('cursor-sdk' as NativeSdkHarness);
      const spawn = service.spawn as ReturnType<typeof vi.fn>;
      const events: string[] = [];
      spawn.mockImplementation(async () => {
        events.push('spawn');
        return {
          pid: PID,
          harnessSessionId: 'sess-cursor-binding',
          onExit: vi.fn(),
          onOutput: vi.fn(),
        } satisfies SpawnResult;
      });
      const probeBinding: LaunchBinding = {
        snapshotId: 'snapshot-launch' as Id<'chatroom_agentLastSentLaunchRequests'>,
        requestId: 'request-probe',
        workspaceId: 'workspace-launch' as Id<'chatroom_workspaces'>,
      };
      const freshBinding: LaunchBinding = {
        ...probeBinding,
        requestId: 'request-fresh',
      };
      const authorizationCalls: Record<string, unknown>[] = [];
      const lifecycleFacts: {
        fact: Record<string, unknown>;
        order?: { journalId: string; sequence: number };
      }[] = [];
      const backend = {
        query: vi.fn().mockResolvedValue({
          prompt: true,
          rolePrompt: 'You are a builder',
          initialMessage: 'Start working',
        }),
        mutation: vi.fn(async (fn: unknown, args: Record<string, unknown>) => {
          const name = getFunctionName(fn as never);
          if (name === 'machines:authorizeAgentStart') {
            events.push('authorize');
            authorizationCalls.push(args);
            return {
              allowed: true,
              binding: authorizationCalls.length === 1 ? probeBinding : freshBinding,
            };
          }
          if (
            name === 'machines:projectAgentLifecycleFact' ||
            name === 'machines:recordAgentActivityHeartbeat'
          ) {
            lifecycleFacts.push({
              fact: args.fact as Record<string, unknown>,
              ...(args.outboxOrder === undefined
                ? {}
                : { order: args.outboxOrder as { journalId: string; sequence: number } }),
            });
          }
          return { success: true, skipped: false };
        }),
      };
      const registry = createAgentLifecycleOutboxRegistry(machineId, () =>
        createAgentLifecycleSend({ sessionId: 'test-session', machineId, backend })
      );
      const enqueuedFacts: AgentLifecycleFact[] = [];
      const deps = createDeps({
        backend,
        sessionId: 'test-session',
        machineId,
        agentServices: new Map([['cursor-sdk', service]]),
        lifecycleOutbox: {
          enqueue: (fact) => {
            enqueuedFacts.push(fact);
            return registry.enqueue(agentLifecycleKey(machineId, fact), fact);
          },
        },
      });
      const manager = new AgentProcessManager(deps);
      const reason = AgentStartReasonCode.USER_START;
      const workingDir = '/workspace/launch';

      try {
        expect(
          await manager.probeStart(
            createOpts({
              agentHarness: 'cursor-sdk',
              model: 'composer-1',
              workingDir,
              reason,
              taskId: 'task-launch',
            })
          )
        ).toEqual({ ok: true });
        const result = await manager.ensureRunning(
          createOpts({
            agentHarness: 'cursor-sdk',
            model: 'composer-1',
            workingDir,
            reason,
            taskId: 'task-launch',
          })
        );

        expect(result).toEqual({ success: true, pid: PID, disposition: 'started' });
        expect(authorizationCalls).toHaveLength(2);
        expect(authorizationCalls[0]).toMatchObject({
          sessionId: 'test-session',
          machineId,
          chatroomId: CHATROOM_ID,
          role: ROLE,
          reason,
          taskId: 'task-launch',
          configuration: {
            agentHarness: 'cursor-sdk',
            model: 'composer-1',
            workingDir,
          },
        });
        expect(events).toEqual(['authorize', 'authorize', 'spawn']);
        expect(spawn).toHaveBeenCalledOnce();
        expect(spawn.mock.calls[0][0]).toMatchObject({
          workingDir,
          model: 'composer-1',
        });
        expect(manager.getSlot(CHATROOM_ID, ROLE, workingDir)).toMatchObject({
          state: 'running',
          pid: PID,
          harness: 'cursor-sdk',
          model: 'composer-1',
          workingDir,
        });
        expect(deps.persistence.persistAgentPid).toHaveBeenCalledWith(
          machineId,
          CHATROOM_ID,
          ROLE,
          PID,
          'cursor-sdk',
          workingDir
        );

        await registry.flushNow();
        await vi.waitFor(() =>
          expect(lifecycleFacts.some((entry) => entry.fact.kind === 'spawned')).toBe(true)
        );
        const enqueuedSpawn = enqueuedFacts.find((fact) => fact.kind === 'spawned');
        const projectedSpawn = lifecycleFacts.find((entry) => entry.fact.kind === 'spawned');
        expect(projectedSpawn?.fact).toEqual(enqueuedSpawn);
        expect(projectedSpawn?.fact).toMatchObject({
          kind: 'spawned',
          chatroomId: CHATROOM_ID,
          role: ROLE,
          pid: PID,
          configuration: {
            agentHarness: 'cursor-sdk',
            model: 'composer-1',
            workingDir,
            binding: freshBinding,
          },
        });
        expect(projectedSpawn?.fact).not.toHaveProperty('model');
        expect(projectedSpawn?.order?.journalId.length).toBeGreaterThan(0);
        expect(projectedSpawn?.order?.sequence).toBeGreaterThan(0);
      } finally {
        await registry.stopAll();
      }
    });

    test('fails closed when authorization admits the launch without a binding', async () => {
      const service = createMockService();
      const spawn = service.spawn as ReturnType<typeof vi.fn>;
      const deps = createDeps({
        agentServices: new Map([['opencode-sdk', service]]),
        lifecycleOutbox: { enqueue: vi.fn().mockResolvedValue({ success: true }) },
        backend: {
          query: vi.fn().mockResolvedValue({
            prompt: true,
            rolePrompt: 'You are a builder',
            initialMessage: 'Start working',
          }),
          mutation: vi.fn(async (fn: unknown) =>
            getFunctionName(fn as never) === 'machines:authorizeAgentStart' ? { allowed: true } : {}
          ),
        },
      });
      const manager = new AgentProcessManager(deps);

      const result = await manager.ensureRunning(createOpts());

      expect(result).toEqual({ success: false, error: 'launch_binding_unavailable' });
      expect(manager.getSlot(CHATROOM_ID, ROLE)?.state).toBe('idle');
      expect(spawn).not.toHaveBeenCalled();
      expect(deps.lifecycleOutbox.enqueue).not.toHaveBeenCalled();
    });

    test('keeps the same role independent across workspaces', async () => {
      await manager.ensureRunning(createOpts({ workingDir: '/workspace/one' }));
      await manager.ensureRunning(createOpts({ workingDir: '/workspace/two' }));

      expect(manager.getSlot(CHATROOM_ID, ROLE, '/workspace/one')).toMatchObject({
        state: 'running',
        workingDir: '/workspace/one',
      });
      expect(manager.getSlot(CHATROOM_ID, ROLE, '/workspace/two')).toMatchObject({
        state: 'running',
        workingDir: '/workspace/two',
      });
      expect(manager.listActive()).toHaveLength(2);

      await manager.stop({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        reason: 'user.stop',
        workingDir: '/workspace/one',
      });

      expect(manager.getSlot(CHATROOM_ID, ROLE, '/workspace/one')?.state).toBe('idle');
      expect(manager.getSlot(CHATROOM_ID, ROLE, '/workspace/two')?.state).toBe('running');
    });

    test('idle → spawning → running: spawns process and transitions correctly', async () => {
      const result = await manager.ensureRunning(createOpts());

      expect(result).toEqual({ success: true, pid: PID, disposition: 'started' });

      const slot = manager.getSlot(CHATROOM_ID, ROLE);
      expect(slot).toBeDefined();
      expect(slot!.state).toBe('running');
      expect(slot!.pid).toBe(PID);
      expect(slot!.harness).toBe('opencode-sdk');
      expect(slot!.model).toBe('gpt-4');
      expect(slot!.workingDir).toBe('/tmp/test');

      // Verify backend interactions
      const service = deps.agentServices.get('opencode-sdk')!;
      expect(service.spawn).toHaveBeenCalledOnce();
      expect(deps.persistence.persistAgentPid).toHaveBeenCalledWith(
        'test-machine',
        CHATROOM_ID,
        ROLE,
        PID,
        'opencode-sdk',
        '/tmp/test'
      );
    });

    test.each(NATIVE_DIRECT_HARNESS_NAMES)(
      'ensureRunning %s emits native:waiting after spawn',
      async (harness) => {
        const { service } = createNativeSdkService(harness);
        deps.agentServices = new Map([[harness, service]]);
        manager = new AgentProcessManager(deps);

        await manager.ensureRunning(
          createOpts({ agentHarness: harness as EnsureRunningOpts['agentHarness'] })
        );

        expect(deps.lifecycleOutbox.enqueue).toHaveBeenCalledWith(
          expect.objectContaining({
            kind: 'activity',
            chatroomId: CHATROOM_ID,
            role: ROLE,
            action: 'native:waiting',
          })
        );
      }
    );

    test('codex-sdk turn-end emits provider unavailable without start failure', async () => {
      const { service, onAgentEndRegistrar } = createNativeSdkService(
        'codex-sdk' as NativeSdkHarness
      );
      deps.agentServices = new Map([['codex-sdk', service]]);
      manager = new AgentProcessManager(deps);

      await manager.ensureRunning(
        createOpts({
          agentHarness: 'codex-sdk',
          model: 'gpt-5.6-luna[reasoning=low]',
        })
      );
      (deps.backend.mutation as ReturnType<typeof vi.fn>).mockClear();

      manager.getSlot(CHATROOM_ID, ROLE)!.recentLogLines = [
        '[codex-sdk:builder run-error] Selected model is at capacity',
      ];
      manager.getSlot(CHATROOM_ID, ROLE)!.lastOutputAt = deps.clock.now() - 31_000;
      const agentEndCb = onAgentEndRegistrar.mock.calls[0][0] as () => void;
      await triggerAgentEnd(manager, agentEndCb);

      const providerFacts = vi
        .mocked(deps.lifecycleOutbox.enqueue)
        .mock.calls.map(([fact]) => fact)
        .filter((fact) => fact.kind === 'status' && fact.errorCode === 'model_capacity');
      expect(providerFacts).toHaveLength(1);
      expect(providerFacts[0]).toMatchObject({
        kind: 'status',
        status: 'error',
        chatroomId: CHATROOM_ID,
        role: ROLE,
        errorSource: 'runtime',
        errorCode: 'model_capacity',
        errorMessage: expect.stringContaining(
          '[codex-sdk:builder run-error] Selected model is at capacity'
        ),
      });
      expect(getMutationCallsByArgs(deps, (args) => typeof args.error === 'string')).toHaveLength(
        0
      );
    });

    test('codex-sdk turn-end skips provider unavailable when output is recent', async () => {
      const { service, onAgentEndRegistrar } = createNativeSdkService(
        'codex-sdk' as NativeSdkHarness
      );
      deps.agentServices = new Map([['codex-sdk', service]]);
      manager = new AgentProcessManager(deps);
      await manager.ensureRunning(
        createOpts({ agentHarness: 'codex-sdk', model: 'gpt-5.6-luna[reasoning=low]' })
      );
      (deps.backend.mutation as ReturnType<typeof vi.fn>).mockClear();
      const slot = manager.getSlot(CHATROOM_ID, ROLE)!;
      slot.recentLogLines = ['[codex-sdk:builder run-error] Selected model is at capacity'];
      slot.lastOutputAt = deps.clock.now();
      const agentEndCb = onAgentEndRegistrar.mock.calls[0][0] as () => void;
      await triggerAgentEnd(manager, agentEndCb);
      expect(
        vi
          .mocked(deps.lifecycleOutbox.enqueue)
          .mock.calls.filter(
            ([fact]) => fact.kind === 'status' && fact.errorCode === 'model_capacity'
          )
      ).toHaveLength(0);
    });

    test('codex-sdk turn-end ignores vitest tool-output false positives', async () => {
      const { service, onAgentEndRegistrar } = createNativeSdkService(
        'codex-sdk' as NativeSdkHarness
      );
      deps.agentServices = new Map([['codex-sdk', service]]);
      manager = new AgentProcessManager(deps);
      await manager.ensureRunning(
        createOpts({ agentHarness: 'codex-sdk', model: 'gpt-5.6-luna[reasoning=low]' })
      );
      (deps.backend.mutation as ReturnType<typeof vi.fn>).mockClear();
      manager.getSlot(CHATROOM_ID, ROLE)!.recentLogLines = [
        '[codex-sdk:builder@7z81x2 tool-output] chatroom-cli:test: rate limited: returns failure\n[codex-sdk:builder@c1 spawn-error] Error\n⚠️ [RateLimiter] Agent spawn rate-limited',
        '[codex-sdk:builder agent_end]',
      ];
      const agentEndCb = onAgentEndRegistrar.mock.calls[0][0] as () => void;
      await triggerAgentEnd(manager, agentEndCb);
      expect(
        getMutationCallsByArgs(
          deps,
          (args) => args.reason === 'rate_limit' || args.reason === 'model_capacity'
        )
      ).toHaveLength(0);
    });

    test('ignores stale agent_end callback after role slot is replaced by a newer process', async () => {
      const STALE_PID = 42;
      const CURRENT_PID = 43;
      const staleOnAgentEndRegistrar = vi.fn();
      const currentOnAgentEndRegistrar = vi.fn();
      let spawnCallCount = 0;
      const harness = 'cursor-sdk' as NativeSdkHarness;
      const liveness = createLivenessAwareProcessKill();
      const service = {
        ...createMockService(),
        id: harness,
        resumeTurn: vi.fn().mockResolvedValue(undefined),
        spawn: vi.fn().mockImplementation(async () => {
          spawnCallCount += 1;
          if (spawnCallCount === 1) {
            liveness.markAlive(STALE_PID);
            return {
              pid: STALE_PID,
              harnessSessionId: 'sess-stale',
              onExit: vi.fn(),
              onOutput: vi.fn(),
              onAgentEnd: staleOnAgentEndRegistrar,
            };
          }
          liveness.markAlive(CURRENT_PID);
          return {
            pid: CURRENT_PID,
            harnessSessionId: 'sess-current',
            onExit: vi.fn(),
            onOutput: vi.fn(),
            onAgentEnd: currentOnAgentEndRegistrar,
          };
        }),
      };
      deps = createDeps({
        agentServices: new Map([[harness, service]]),
        processes: { kill: liveness.kill },
      });
      manager = new AgentProcessManager(deps);

      await manager.ensureRunning(createOpts({ agentHarness: harness }));
      const staleAgentEndCb = staleOnAgentEndRegistrar.mock.calls[0][0] as () => void;
      expect(staleAgentEndCb).toBeTypeOf('function');

      await manager.stop({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        reason: 'user.stop',
      });
      await manager.ensureRunning(createOpts({ agentHarness: harness, wantResume: false }));

      const slot = manager.getSlot(CHATROOM_ID, ROLE);
      expect(slot?.pid).toBe(CURRENT_PID);
      expect(slot?.state).toBe('running');

      (deps.backend.mutation as ReturnType<typeof vi.fn>).mockClear();
      await triggerAgentEnd(manager, staleAgentEndCb);

      expect(manager.getSlot(CHATROOM_ID, ROLE)?.pid).toBe(CURRENT_PID);
      expect(manager.getSlot(CHATROOM_ID, ROLE)?.state).toBe('running');

      const currentAgentEndCb = currentOnAgentEndRegistrar.mock.calls[0][0] as () => void;
      await triggerAgentEnd(manager, currentAgentEndCb);
    });

    test('substitutes the native bootstrap prompt when backend returns an empty initialMessage', async () => {
      // Use case-level regression guard: composeInitMessage in the backend currently
      // returns '' for every role. The manager must wrap that via createSpawnPrompt
      // before calling service.spawn so harnesses never receive an empty user message.
      // Without this, the opencode-sdk harness sends parts:[{text:''}] which
      // some providers (e.g. MiniMax) reject with `messages must not be empty`.
      (deps.backend.query as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        prompt: true,
        rolePrompt: 'You are a builder',
        initialMessage: '',
      });

      await manager.ensureRunning(createOpts());

      const service = deps.agentServices.get('opencode-sdk')!;
      expect(service.spawn).toHaveBeenCalledOnce();
      const spawnArgs = (service.spawn as ReturnType<typeof vi.fn>).mock.calls[0][0];
      expect(spawnArgs.prompt).toBe(createSpawnPrompt(undefined, { nativeBootstrap: true }));
      expect(spawnArgs.systemPrompt).toBe('You are a builder');
    });

    test('opencode-sdk spawn passes harnessSessionId to lifecycle outbox', async () => {
      const opencodeSdkService = {
        ...createMockService(),
        id: 'opencode-sdk',
        spawn: vi.fn().mockResolvedValue({
          pid: PID,
          harnessSessionId: 'sess-opencode-start',
          onExit: vi.fn(),
          onOutput: vi.fn(),
          onAgentEnd: vi.fn(),
        }),
      };
      deps.agentServices = new Map([['opencode-sdk', opencodeSdkService]]);
      manager = new AgentProcessManager(deps);

      await manager.ensureRunning(createOpts({ agentHarness: 'opencode-sdk', wantResume: false }));

      expect(deps.lifecycleOutbox.enqueue).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'spawned',
          pid: PID,
          harnessSessionId: 'sess-opencode-start',
        })
      );
    });

    test('claude-sdk spawn stores provisional UUID harnessSessionId for native delivery', async () => {
      const provisionalId = 'b9a4f2e1-3c7d-4a5b-9e8f-1a2b3c4d5e6f';
      const claudeSdkService = {
        ...createMockService(),
        id: 'claude-sdk',
        spawn: vi.fn().mockResolvedValue({
          pid: PID,
          harnessSessionId: provisionalId,
          onExit: vi.fn(),
          onOutput: vi.fn(),
          onAgentEnd: vi.fn(),
        }),
      };
      deps.agentServices = new Map([['claude-sdk', claudeSdkService]]);
      manager = new AgentProcessManager(deps);

      await manager.ensureRunning(createOpts({ agentHarness: 'claude-sdk', wantResume: false }));

      expect(manager.getSlot(CHATROOM_ID, ROLE)!.harnessSessionId).toBe(provisionalId);
      expect(deps.lifecycleOutbox.enqueue).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'spawned',
          harnessSessionId: provisionalId,
        })
      );
    });

    test('second start while running is idempotent and keeps the existing PID', async () => {
      await manager.ensureRunning(createOpts());

      const service = deps.agentServices.get('opencode-sdk')!;
      (service.stop as ReturnType<typeof vi.fn>).mockClear();
      (service.spawn as ReturnType<typeof vi.fn>).mockClear();
      (deps.logEvent as ReturnType<typeof vi.fn>).mockClear();

      const result = await manager.ensureRunning(createOpts());

      expect(result).toEqual({
        success: true,
        pid: PID,
        disposition: 'already_started',
      });
      expect(service.stop).not.toHaveBeenCalled();
      expect(service.spawn).not.toHaveBeenCalled();
      expect(manager.getSlot(CHATROOM_ID, ROLE)!.pid).toBe(PID);
      expect(deps.logEvent).not.toHaveBeenCalled();
    });

    test('persisted live PID without slot is killed before spawn', async () => {
      const ORPHAN_PID = 7777;
      (
        deps.processes.kill as typeof deps.processes.kill & { markAlive: (pid: number) => void }
      ).markAlive(ORPHAN_PID);
      (deps.persistence.listAgentEntries as ReturnType<typeof vi.fn>).mockResolvedValue([
        {
          chatroomId: CHATROOM_ID,
          role: ROLE,
          entry: { pid: ORPHAN_PID, harness: 'opencode-sdk' },
        },
      ]);

      const result = await manager.ensureRunning(createOpts());

      expect(result).toEqual({ success: true, pid: PID, disposition: 'started' });
      const service = deps.agentServices.get('opencode-sdk')!;
      expect(service.stop).toHaveBeenCalledWith(ORPHAN_PID);
      expect(untrackChildPid).toHaveBeenCalledWith(ORPHAN_PID);
      expect(deps.persistence.clearAgentPid).toHaveBeenCalledWith(
        'test-machine',
        CHATROOM_ID,
        ROLE,
        '/tmp/test'
      );
      expect(deps.logEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          pid: ORPHAN_PID,
          stopReason: 'daemon.respawn',
        })
      );
    });

    test('refused authorization leaves a persisted live agent untouched', async () => {
      const ORPHAN_PID = 7778;
      (
        deps.processes.kill as typeof deps.processes.kill & { markAlive: (pid: number) => void }
      ).markAlive(ORPHAN_PID);
      (deps.persistence.listAgentEntries as ReturnType<typeof vi.fn>).mockResolvedValue([
        {
          chatroomId: CHATROOM_ID,
          role: ROLE,
          entry: { pid: ORPHAN_PID, harness: 'opencode-sdk' },
        },
      ]);
      (deps.backend.mutation as ReturnType<typeof vi.fn>).mockResolvedValue({
        allowed: false,
        reason: 'stopped',
      });

      const result = await manager.ensureRunning(createOpts());

      expect(result).toEqual({ success: false, error: 'stopped' });
      expect(deps.agentServices.get('opencode-sdk')!.stop).not.toHaveBeenCalled();
      expect(deps.processes.kill).not.toHaveBeenCalledWith(ORPHAN_PID, 'SIGTERM');
      expect(deps.processes.kill).not.toHaveBeenCalledWith(ORPHAN_PID, 'SIGKILL');
      expect(deps.persistence.clearAgentPid).not.toHaveBeenCalled();
      expect(deps.lifecycleOutbox.enqueue).not.toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'exited', pid: ORPHAN_PID })
      );
      expect(manager.getSlot(CHATROOM_ID, ROLE)).toMatchObject({ state: 'idle' });
    });

    test('refused authorization with no live process leaves the slot idle', async () => {
      (deps.backend.mutation as ReturnType<typeof vi.fn>).mockResolvedValue({
        allowed: false,
        reason: 'stopped',
      });

      const result = await manager.ensureRunning(createOpts());

      expect(result).toEqual({ success: false, error: 'stopped' });
      expect(manager.getSlot(CHATROOM_ID, ROLE)).toMatchObject({ state: 'idle' });
      expect(deps.agentServices.get('opencode-sdk')!.spawn).not.toHaveBeenCalled();
    });

    test('a refused start emits an audit event with the caller reason and no status fact', async () => {
      (deps.backend.mutation as ReturnType<typeof vi.fn>).mockResolvedValue({
        allowed: false,
        reason: 'stopped',
      });
      const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      try {
        const result = await manager.ensureRunning(
          createOpts({
            reason: AgentStartReasonCode.PLATFORM_TASK_START_IN_NEW_SESSION,
            taskId: 'task_1',
          })
        );

        expect(result).toEqual({ success: false, error: 'stopped' });
        expect(deps.logEvent).toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'agent.startFailed',
            chatroomId: CHATROOM_ID,
            role: ROLE,
            machineId: 'test-machine',
            reason: AgentStartReasonCode.PLATFORM_TASK_START_IN_NEW_SESSION,
            error: 'stopped',
            taskId: 'task_1',
          })
        );
        expect(deps.lifecycleOutbox.enqueue).not.toHaveBeenCalled();
        expect(consoleLog).toHaveBeenCalledWith(expect.stringContaining('start refused'));
      } finally {
        consoleLog.mockRestore();
      }
    });

    test.each<{ reason: EnsureRunningOpts['reason']; taskId?: string }>([
      { reason: AgentStartReasonCode.USER_RESTART },
      { reason: DaemonStartReasonCode.RESPAWN },
      { reason: AgentStartReasonCode.PLATFORM_TASK_START_IN_NEW_SESSION, taskId: 'task_1' },
    ])(
      'a refused probe with reason $reason emits one audit event and no status fact',
      async ({ reason, taskId }) => {
        (deps.backend.mutation as ReturnType<typeof vi.fn>).mockResolvedValue({
          allowed: false,
          reason: 'stopped',
        });
        const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        try {
          const probe = await manager.probeStart(
            createOpts({ reason, ...(taskId === undefined ? {} : { taskId }) })
          );

          expect(probe).toEqual({ ok: false, result: { success: false, error: 'stopped' } });
          expect(deps.logEvent).toHaveBeenCalledTimes(1);
          expect(deps.logEvent).toHaveBeenCalledWith(
            expect.objectContaining({
              type: 'agent.startFailed',
              chatroomId: CHATROOM_ID,
              role: ROLE,
              machineId: 'test-machine',
              agentHarness: 'opencode-sdk',
              workingDir: '/tmp/test',
              reason,
              error: 'stopped',
              ...(taskId === undefined ? {} : { taskId }),
            })
          );
          expect(deps.lifecycleOutbox.enqueue).not.toHaveBeenCalled();
          expect(consoleLog).toHaveBeenCalledWith(expect.stringContaining('start refused'));
        } finally {
          consoleLog.mockRestore();
        }
      }
    );

    test('an authorization exception emits an audit event and no status fact', async () => {
      deps = createDeps({
        spawning: {
          shouldAllowSpawn: vi.fn(() => {
            throw new Error('limiter down');
          }),
          wouldAllowSpawn: vi.fn().mockReturnValue({ allowed: true }),
        },
      });
      manager = new AgentProcessManager(deps);
      const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      try {
        await expect(
          manager.ensureRunning(createOpts({ reason: AgentStartReasonCode.USER_RESTART }))
        ).resolves.toEqual({ success: false, error: 'authorization_failed: limiter down' });

        expect(deps.logEvent).toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'agent.startFailed',
            reason: AgentStartReasonCode.USER_RESTART,
            error: 'authorization_failed: limiter down',
          })
        );
        expect(deps.lifecycleOutbox.enqueue).not.toHaveBeenCalled();
      } finally {
        consoleLog.mockRestore();
      }
    });

    test('rejected authorization restores an idle slot and keeps a persisted live process', async () => {
      const ORPHAN_PID = 7781;
      (
        deps.processes.kill as typeof deps.processes.kill & { markAlive: (pid: number) => void }
      ).markAlive(ORPHAN_PID);
      (deps.persistence.listAgentEntries as ReturnType<typeof vi.fn>).mockResolvedValue([
        {
          chatroomId: CHATROOM_ID,
          role: ROLE,
          entry: { pid: ORPHAN_PID, harness: 'opencode-sdk' },
        },
      ]);
      (deps.backend.mutation as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('network down')
      );
      await expect(manager.ensureRunning(createOpts())).resolves.toMatchObject({
        success: false,
        error: expect.stringContaining('authorization_unavailable'),
      });
      expect(manager.getSlot(CHATROOM_ID, ROLE)?.state).toBe('idle');
      expect(deps.logEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'agent.startFailed',
          error: 'authorization_unavailable: network down',
        })
      );
      expect(deps.agentServices.get('opencode-sdk')!.stop).not.toHaveBeenCalled();
      expect(deps.processes.kill).not.toHaveBeenCalledWith(ORPHAN_PID, 'SIGTERM');
    });

    test('rejected authorization restores a stopping slot with its live pid', async () => {
      await manager.ensureRunning(createOpts());
      const service = deps.agentServices.get('opencode-sdk')!;
      (service.stop as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('stop failed'));
      markUnkillable(deps, PID);
      await manager.stop({ chatroomId: CHATROOM_ID, role: ROLE, reason: 'user.stop', pid: PID });
      (deps.backend.mutation as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('network down')
      );
      await expect(manager.ensureRunning(createOpts())).resolves.toMatchObject({
        success: false,
        error: expect.stringContaining('authorization_unavailable'),
      });
      expect(manager.getSlot(CHATROOM_ID, ROLE)).toMatchObject({ state: 'stopping', pid: PID });
      expect(service.stop).toHaveBeenCalledTimes(1);
      expect(deps.processes.kill).not.toHaveBeenCalledWith(PID, 'SIGTERM');
    });

    test('probeStart returns refusal without changing the slot or stopping a live agent', async () => {
      await manager.ensureRunning(createOpts());
      const prior = manager.getSlot(CHATROOM_ID, ROLE);
      (deps.backend.mutation as ReturnType<typeof vi.fn>).mockResolvedValue({
        allowed: false,
        reason: 'stopped',
      });
      await expect(manager.probeStart(createOpts())).resolves.toEqual({
        ok: false,
        result: { success: false, error: 'stopped' },
      });
      expect(manager.getSlot(CHATROOM_ID, ROLE)).toMatchObject(prior!);
      expect(deps.agentServices.get('opencode-sdk')!.stop).not.toHaveBeenCalled();
      expect(deps.processes.kill).not.toHaveBeenCalledWith(PID, 'SIGTERM');

      (deps.backend.mutation as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('network down')
      );
      await expect(manager.probeStart(createOpts())).resolves.toMatchObject({
        ok: false,
        result: { success: false, error: expect.stringContaining('authorization_unavailable') },
      });
      expect(manager.getSlot(CHATROOM_ID, ROLE)).toMatchObject(prior!);
      expect(deps.agentServices.get('opencode-sdk')!.stop).not.toHaveBeenCalled();
      expect(deps.processes.kill).not.toHaveBeenCalledWith(PID, 'SIGTERM');
    });

    test('probe rate limit does not consume or call the consuming gate', async () => {
      (deps.spawning.wouldAllowSpawn as ReturnType<typeof vi.fn>).mockReturnValueOnce({
        allowed: false,
        retryAfterMs: 12_000,
      });
      await expect(manager.probeStart(createOpts())).resolves.toMatchObject({
        ok: false,
        result: { success: false, error: 'rate_limited' },
      });
      expect(deps.spawning.wouldAllowSpawn).toHaveBeenCalledOnce();
      expect(deps.spawning.shouldAllowSpawn).not.toHaveBeenCalled();
      expect(deps.backend.mutation).not.toHaveBeenCalled();
    });

    test('authorization gate throws restore the slot and allow a later start', async () => {
      await manager.ensureRunning(createOpts());
      const service = deps.agentServices.get('opencode-sdk')!;
      (service.stop as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('stop failed'));
      markUnkillable(deps, PID);
      await manager.stop({ chatroomId: CHATROOM_ID, role: ROLE, reason: 'user.stop', pid: PID });
      (deps.spawning.shouldAllowSpawn as ReturnType<typeof vi.fn>).mockImplementationOnce(() => {
        throw new Error('limiter fault');
      });

      await expect(manager.ensureRunning(createOpts())).resolves.toMatchObject({
        success: false,
        error: expect.stringContaining('authorization_failed: limiter fault'),
      });
      expect(manager.getSlot(CHATROOM_ID, ROLE)).toMatchObject({
        state: 'stopping',
        pid: PID,
        startOperation: undefined,
        pendingOperation: undefined,
      });

      await expect(manager.ensureRunning(createOpts())).resolves.toMatchObject({ success: true });
    });

    test('probe peeks, then ensureRunning consumes and authorizes again', async () => {
      const opts = createOpts();
      expect(await manager.probeStart(opts)).toEqual({ ok: true });
      expect(deps.spawning.wouldAllowSpawn).toHaveBeenCalledOnce();
      expect(deps.spawning.shouldAllowSpawn).not.toHaveBeenCalled();
      await expect(manager.ensureRunning(opts)).resolves.toMatchObject({
        success: true,
        pid: PID,
      });
      expect(deps.spawning.shouldAllowSpawn).toHaveBeenCalledOnce();
      expect(deps.backend.mutation).toHaveBeenCalledTimes(2);
      expect(deps.agentServices.get('opencode-sdk')!.spawn).toHaveBeenCalledOnce();
    });

    test('allowed authorization kills the persisted orphan before spawn', async () => {
      const ORPHAN_PID = 7779;
      (
        deps.processes.kill as typeof deps.processes.kill & { markAlive: (pid: number) => void }
      ).markAlive(ORPHAN_PID);
      (deps.persistence.listAgentEntries as ReturnType<typeof vi.fn>).mockResolvedValue([
        {
          chatroomId: CHATROOM_ID,
          role: ROLE,
          entry: { pid: ORPHAN_PID, harness: 'opencode-sdk' },
        },
      ]);

      const result = await manager.ensureRunning(createOpts());

      expect(result).toEqual({ success: true, pid: PID, disposition: 'started' });
      const authorizeCallOrder = (deps.backend.mutation as ReturnType<typeof vi.fn>).mock
        .invocationCallOrder[0];
      const stopCallOrder = (
        deps.agentServices.get('opencode-sdk')!.stop as ReturnType<typeof vi.fn>
      ).mock.invocationCallOrder[0];
      expect(authorizeCallOrder).toBeDefined();
      expect(stopCallOrder).toBeDefined();
      expect(authorizeCallOrder).toBeLessThan(stopCallOrder!);
      expect(deps.agentServices.get('opencode-sdk')!.stop).toHaveBeenCalledWith(ORPHAN_PID);
    });

    test('running slot with dead PID: resets to idle and spawns', async () => {
      await manager.ensureRunning(createOpts());

      const service = deps.agentServices.get('opencode-sdk')!;
      (service.spawn as ReturnType<typeof vi.fn>).mockClear();

      // First kill(pid, 0) in ensureRunning liveness check throws → dead
      (deps.processes.kill as ReturnType<typeof vi.fn>).mockImplementation(
        (_pid: number, signal?: number | string) => {
          if (signal === 0) {
            throw new Error('ESRCH');
          }
        }
      );

      const result = await manager.ensureRunning(createOpts());

      expect(result).toEqual({ success: true, pid: PID, disposition: 'started' });
      expect(service.spawn).toHaveBeenCalledOnce();
    });

    test('concurrent calls with the same configuration await the first start', async () => {
      let resolveSpawn: (value: any) => void;
      const spawnPromise = new Promise((resolve) => {
        resolveSpawn = resolve;
      });

      const service = deps.agentServices.get('opencode-sdk')!;
      (service.spawn as ReturnType<typeof vi.fn>).mockImplementation(async () => {
        await spawnPromise;
        return {
          pid: PID,
          onExit: vi.fn(),
          onOutput: vi.fn(),
          onAgentEnd: vi.fn(),
        };
      });

      // Fire both concurrently
      const p1 = manager.ensureRunning(createOpts());
      const p2 = manager.ensureRunning(createOpts());

      // Resolve the spawn
      resolveSpawn!(undefined);

      const [r1, r2] = await Promise.all([p1, p2]);

      expect(r1).toEqual({ success: true, pid: PID, disposition: 'started' });
      expect(r2).toEqual({ success: true, pid: PID, disposition: 'started' });
      expect(service.spawn).toHaveBeenCalledTimes(1);
      expect(service.stop).not.toHaveBeenCalled();
      expect(deps.processes.kill).not.toHaveBeenCalledWith(PID, 'SIGTERM');
      expect(deps.processes.kill).not.toHaveBeenCalledWith(PID, 'SIGKILL');
    });

    test('a different configuration joins as start_in_progress', async () => {
      let resolveSpawn!: (value: any) => void;
      const spawnPromise = new Promise((resolve) => {
        resolveSpawn = resolve;
      });
      const service = deps.agentServices.get('opencode-sdk')!;
      (service.spawn as ReturnType<typeof vi.fn>).mockImplementation(async () => {
        await spawnPromise;
        return { pid: PID, onExit: vi.fn(), onOutput: vi.fn(), onAgentEnd: vi.fn() };
      });
      const p1 = manager.ensureRunning(createOpts());
      await vi.waitFor(() => expect(service.spawn).toHaveBeenCalledOnce());
      manager.getSlot(CHATROOM_ID, ROLE)!.pid = PID;
      const p2 = manager.ensureRunning({ ...createOpts(), model: 'other' });
      await expect(p2).resolves.toEqual({
        success: true,
        pid: PID,
        disposition: 'start_in_progress',
      });
      resolveSpawn(undefined);
      await expect(p1).resolves.toEqual({ success: true, pid: PID, disposition: 'started' });
      expect(service.spawn).toHaveBeenCalledTimes(1);
      expect(service.stop).not.toHaveBeenCalled();
      expect(deps.processes.kill).not.toHaveBeenCalledWith(PID, 'SIGTERM');
    });

    test('explicit start clears stop intent while it joins an in-flight start', async () => {
      let resolveSpawn!: (value: any) => void;
      const spawnPromise = new Promise((resolve) => {
        resolveSpawn = resolve;
      });
      const service = deps.agentServices.get('opencode-sdk')!;
      (service.spawn as ReturnType<typeof vi.fn>).mockImplementation(async () => {
        await spawnPromise;
        return { pid: PID, onExit: vi.fn(), onOutput: vi.fn(), onAgentEnd: vi.fn() };
      });
      const p1 = manager.ensureRunning(createOpts());
      manager.markChatroomStopIntent(CHATROOM_ID, 'user.stop');
      expect(manager.isStopRequested(CHATROOM_ID, ROLE)).toBe(true);
      const p2 = manager.ensureRunning(createOpts({ reason: AgentStartReasonCode.USER_START }));
      expect(manager.isStopRequested(CHATROOM_ID, ROLE)).toBe(false);
      resolveSpawn(undefined);
      await Promise.all([p1, p2]);
    });

    test('room lifecycle drain waits for an in-flight start', async () => {
      let resolveSpawn!: (value: any) => void;
      const spawnPromise = new Promise((resolve) => {
        resolveSpawn = resolve;
      });
      const service = deps.agentServices.get('opencode-sdk')!;
      (service.spawn as ReturnType<typeof vi.fn>).mockImplementation(async () => {
        await spawnPromise;
        return { pid: PID, onExit: vi.fn(), onOutput: vi.fn(), onAgentEnd: vi.fn() };
      });
      const start = manager.ensureRunning(createOpts());
      await vi.waitFor(() => expect(service.spawn).toHaveBeenCalledOnce());
      manager.getSlot(CHATROOM_ID, ROLE)!.pid = PID;
      const stop = vi.spyOn(manager, 'stop');
      await expect(
        manager.stop({ chatroomId: CHATROOM_ID, role: ROLE, reason: 'user.stop', pid: PID })
      ).resolves.toEqual({ success: true });
      const joinedStart = manager.ensureRunning(createOpts({ model: 'different-model' }));
      await expect(joinedStart).resolves.toMatchObject({
        success: true,
        disposition: 'start_in_progress',
      });
      let drained = false;
      const drain = manager.awaitRoomLifecycleSettled(CHATROOM_ID).then(() => {
        drained = true;
      });
      await Promise.resolve();
      expect(drained).toBe(false);
      resolveSpawn(undefined);
      await Promise.all([start, drain]);
      expect(drained).toBe(true);
      expect(stop).toHaveBeenCalledOnce();
      expect(service.spawn).toHaveBeenCalledOnce();
    });

    test('room lifecycle drain rejects with a tagged timeout error for a hung operation', async () => {
      await manager.ensureRunning(createOpts());
      const slot = manager.getSlot(CHATROOM_ID, ROLE)!;
      slot.pendingOperation = new Promise(() => {});

      vi.useFakeTimers();
      try {
        const rejection = manager.awaitRoomLifecycleSettled(CHATROOM_ID).then(
          () => undefined,
          (error: unknown) => error
        );
        await vi.advanceTimersByTimeAsync(AGENT_LIFECYCLE_OPERATION_TIMEOUT_MS);
        await expect(rejection).resolves.toMatchObject({
          _tag: 'LifecycleDrainTimeoutError',
          message: `timed out waiting for admitted lifecycle operations in room ${CHATROOM_ID}`,
        });
      } finally {
        vi.useRealTimers();
      }
    });

    test('start without workingDir joins the role in-flight start', async () => {
      let resolveSpawn!: (value: any) => void;
      const spawnPromise = new Promise((resolve) => {
        resolveSpawn = resolve;
      });
      const service = deps.agentServices.get('opencode-sdk')!;
      (service.spawn as ReturnType<typeof vi.fn>).mockImplementation(async () => {
        await spawnPromise;
        return { pid: PID, onExit: vi.fn(), onOutput: vi.fn(), onAgentEnd: vi.fn() };
      });
      const p1 = manager.ensureRunning(createOpts());
      const p2 = manager.ensureRunning({
        ...createOpts(),
        workingDir: undefined,
      } as unknown as EnsureRunningOpts);
      resolveSpawn(undefined);
      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1).toEqual({ success: true, pid: PID, disposition: 'started' });
      expect(r2).toEqual(r1);
      expect(service.spawn).toHaveBeenCalledOnce();
      expect(service.stop).not.toHaveBeenCalled();
    });

    test('second start during respawn spawn awaits the first spawn', async () => {
      const ORPHAN_PID = 7780;
      (
        deps.processes.kill as typeof deps.processes.kill & { markAlive: (pid: number) => void }
      ).markAlive(ORPHAN_PID);
      (deps.persistence.listAgentEntries as ReturnType<typeof vi.fn>).mockResolvedValue([
        {
          chatroomId: CHATROOM_ID,
          role: ROLE,
          entry: { pid: ORPHAN_PID, harness: 'opencode-sdk' },
        },
      ]);
      let resolveSpawn!: (value: SpawnResult) => void;
      const spawnPromise = new Promise<SpawnResult>((resolve) => {
        resolveSpawn = resolve;
      });
      const service = deps.agentServices.get('opencode-sdk')!;
      (service.spawn as ReturnType<typeof vi.fn>).mockClear();
      (service.spawn as ReturnType<typeof vi.fn>).mockImplementation(async () => spawnPromise);

      const p1 = manager.ensureRunning(createOpts());
      await vi.waitFor(() => expect(service.spawn).toHaveBeenCalledOnce());
      manager.getSlot(CHATROOM_ID, ROLE)!.pid = PID;
      const stop = vi.spyOn(manager, 'stop');
      await expect(
        manager.stop({ chatroomId: CHATROOM_ID, role: ROLE, reason: 'user.stop', pid: PID })
      ).resolves.toEqual({ success: true });
      const p2 = manager.ensureRunning(createOpts());
      resolveSpawn({
        pid: PID,
        onExit: vi.fn(),
        onOutput: vi.fn(),
        onAgentEnd: vi.fn(),
      });

      const [r1, r2] = await Promise.all([p1, p2]);
      expect(stop).toHaveBeenCalledOnce();
      expect(service.spawn).toHaveBeenCalledOnce();
      expect(deps.processes.kill).not.toHaveBeenCalledWith(PID, 'SIGTERM');
      expect(deps.processes.kill).not.toHaveBeenCalledWith(PID, 'SIGKILL');
      expect(r2).toEqual(r1);
    });

    test('rate limited: returns failure, slot stays idle', async () => {
      (deps.spawning.shouldAllowSpawn as ReturnType<typeof vi.fn>).mockReturnValue({
        allowed: false,
      });

      const result = await manager.ensureRunning(createOpts());

      expect(result).toEqual({ success: false, error: 'rate_limited' });

      const slot = manager.getSlot(CHATROOM_ID, ROLE);
      expect(slot!.state).toBe('idle');
      expect(deps.backend.mutation).not.toHaveBeenCalled();
    });

    test('spawn fails: returns failure, slot transitions back to idle', async () => {
      const service = deps.agentServices.get('opencode-sdk')!;
      (service.spawn as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('spawn error'));

      const result = await manager.ensureRunning(createOpts());

      expect(result).toEqual({ success: false, error: 'Failed to spawn agent: spawn error' });

      const slot = manager.getSlot(CHATROOM_ID, ROLE);
      expect(slot!.state).toBe('idle');
    });

    test('deepseek-sdk main-room start spawns through the service and stores harnessSessionId', async () => {
      const deepseekSdkService = {
        ...createMockService(),
        id: 'deepseek-sdk',
        spawn: vi.fn().mockResolvedValue({
          pid: PID,
          harnessSessionId: 'dsh-session-1',
          onExit: vi.fn(),
          onOutput: vi.fn(),
          onAgentEnd: vi.fn(),
        }),
      };
      deps.agentServices = new Map([['deepseek-sdk', deepseekSdkService]]);
      manager = new AgentProcessManager(deps);

      const result = await manager.ensureRunning(
        createOpts({ agentHarness: 'deepseek-sdk', model: 'deepseek-official/deepseek-flash' })
      );

      expect(result).toMatchObject({ success: true, pid: PID });
      const slot = manager.getSlot(CHATROOM_ID, ROLE);
      expect(slot?.state).toBe('running');
      expect(slot?.harness).toBe('deepseek-sdk');
      expect(slot?.harnessSessionId).toBe('dsh-session-1');
      expect(deps.lifecycleOutbox.enqueue).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'spawned',
          harnessSessionId: 'dsh-session-1',
        })
      );
    });

    test('deepseek-sdk spawn receives wantResume and onSystemPromptObserved', async () => {
      for (const wantResume of [true, false]) {
        const deepseekSdkService = {
          ...createMockService(),
          id: 'deepseek-sdk',
          spawn: vi.fn().mockResolvedValue({
            pid: PID,
            harnessSessionId: 'dsh-session-2',
            onExit: vi.fn(),
            onOutput: vi.fn(),
            onAgentEnd: vi.fn(),
          }),
        };
        const captureDeps = depsWithCapture();
        captureDeps.agentServices = new Map([['deepseek-sdk', deepseekSdkService]]);
        const captureManager = new AgentProcessManager(captureDeps);

        await captureManager.ensureRunning(
          createOpts({
            agentHarness: 'deepseek-sdk',
            model: 'deepseek-official/deepseek-flash',
            wantResume,
          })
        );

        const spawnOptions = (deepseekSdkService.spawn as ReturnType<typeof vi.fn>).mock
          .calls[0][0] as SpawnOptions;
        expect(spawnOptions.wantResume).toBe(wantResume);
        expect(spawnOptions.deferInitialTurn).toBe(true);
        expect(spawnOptions.onSystemPromptObserved).toBeTypeOf('function');
      }
    });

    test('deepseek-sdk start failure leaves the slot idle and the manager usable', async () => {
      const failingDeepseekService = {
        ...createMockService(),
        id: 'deepseek-sdk',
        spawn: vi
          .fn()
          .mockRejectedValue(
            new Error('deepseek-sdk unavailable: no dsh launcher was found on PATH.')
          ),
      };
      const opencodeService = createMockService();
      deps.agentServices = new Map<string, RemoteAgentService>([
        ['deepseek-sdk', failingDeepseekService],
        ['opencode-sdk', opencodeService],
      ]);
      manager = new AgentProcessManager(deps);

      const failed = await manager.ensureRunning(
        createOpts({ agentHarness: 'deepseek-sdk', model: 'deepseek-official/deepseek-flash' })
      );

      expect(failed).toEqual({
        success: false,
        error:
          'Failed to spawn agent: deepseek-sdk unavailable: no dsh launcher was found on PATH.',
      });
      const slot = manager.getSlot(CHATROOM_ID, ROLE);
      expect(slot?.state).toBe('idle');
      expect(slot?.pid).toBeUndefined();
      expect(opencodeService.spawn).not.toHaveBeenCalled();

      const next = await manager.ensureRunning(createOpts({ agentHarness: 'opencode-sdk' }));
      expect(next).toMatchObject({ success: true, pid: PID });
    });

    test('invalid working dir: returns failure', async () => {
      (deps.fs.stat as ReturnType<typeof vi.fn>).mockResolvedValue({
        isDirectory: () => false,
      });

      const result = await manager.ensureRunning(createOpts());

      expect(result.success).toBe(false);
      expect(result.error).toContain('not a directory');
    });

    test('working dir does not exist: returns failure', async () => {
      (deps.fs.stat as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('ENOENT'));

      const result = await manager.ensureRunning(createOpts());

      expect(result.success).toBe(false);
      expect(result.error).toContain('does not exist');
    });

    test('unknown harness: returns failure', async () => {
      await manager.ensureRunning(
        createOpts({ agentHarness: 'cursor-sdk' }) // Use valid type but no service registered
      );
      // Remove the cursor service so it's "unknown"
      deps.agentServices.delete('cursor-sdk');

      const result2 = await manager.ensureRunning({
        ...createOpts(),
        agentHarness: 'cursor-sdk', // valid type, but no service for it
      });

      expect(result2.success).toBe(false);
      expect(result2.error).toContain('Unknown agent harness');
    });

    test('init prompt fetch fails: returns failure', async () => {
      (deps.backend.query as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('network error')
      );

      const result = await manager.ensureRunning(createOpts());

      expect(result.success).toBe(false);
      expect(result.error).toContain('Failed to fetch init prompt');
    });

    test('ensureRunning clears stuck stopping slot beyond timeout before spawning', async () => {
      await manager.ensureRunning(createOpts());
      (deps.logEvent as ReturnType<typeof vi.fn>).mockClear();
      const slot = manager.getSlot(CHATROOM_ID, ROLE)!;
      slot.state = 'stopping';
      slot.stoppingSince = Date.now() - STOPPING_TIMEOUT_MS - 1_000;
      slot.pendingOperation = new Promise(() => {}); // simulate hung doStop

      const result = await manager.ensureRunning(createOpts());

      expect(result).toEqual({ success: true, pid: PID, disposition: 'started' });
      expect(slot.state).toBe('running');
      expect(slot.pid).toBe(PID);
      expect(slot.stoppingSince).toBeUndefined();

      const timeoutExits = getLogEventCallsByArgs(
        deps,
        (args) => args.stopReason === 'daemon.stop_timeout' && args.pid === PID
      );
      expect(timeoutExits).toHaveLength(1);
    });
  });

  describe('stop intent fencing', () => {
    test('explicit user.start clears stop intent and allows ensureRunning', async () => {
      await manager.ensureRunning(createOpts());
      manager.markStopIntent(CHATROOM_ID, ROLE, 'user.stop', PID);

      const result = await manager.ensureRunning(
        createOpts({ reason: AgentStartReasonCode.USER_START })
      );

      expect(result.success).toBe(true);
    });

    test.each([
      AgentStartReasonCode.PLATFORM_PENDING_TASK_WAKE,
      AgentStartReasonCode.PLATFORM_TASK_MONITOR_NUDGE,
    ])('%s cannot clear user stop intent', async (reason) => {
      await manager.ensureRunning(createOpts());
      const slot = manager.getSlot(CHATROOM_ID, ROLE)!;
      manager.markStopIntent(CHATROOM_ID, ROLE, 'user.stop', slot.pid);

      const result = await manager.ensureRunning(
        createOpts({
          reason,
          taskId: 'task-1',
        })
      );

      expect(result).toMatchObject({ success: false, error: 'stop_requested' });
      expect(manager.isStopRequested(CHATROOM_ID, ROLE)).toBe(true);
    });

    test.each([
      AgentStartReasonCode.PLATFORM_PENDING_TASK_WAKE,
      AgentStartReasonCode.PLATFORM_TASK_MONITOR_NUDGE,
    ])('rejects autonomous %s starts without a live slot', async (reason) => {
      const service = deps.agentServices.get('opencode-sdk')!;
      const result = await manager.ensureRunning(createOpts({ reason }));

      expect(result).toMatchObject({ success: false, error: 'agent_not_running' });
      expect(service.spawn).not.toHaveBeenCalled();
      expect(manager.getSlot(CHATROOM_ID, ROLE)).toBeUndefined();
    });

    test('rejects pending task wake for an idle slot without spawning', async () => {
      await manager.ensureRunning(createOpts());
      const slot = manager.getSlot(CHATROOM_ID, ROLE)!;
      slot.state = 'idle';
      slot.pid = undefined;
      const service = deps.agentServices.get('opencode-sdk')!;
      const spawn = service.spawn as ReturnType<typeof vi.fn>;
      const spawnCount = spawn.mock.calls.length;

      const result = await manager.ensureRunning(
        createOpts({ reason: AgentStartReasonCode.PLATFORM_PENDING_TASK_WAKE })
      );

      expect(result).toMatchObject({ success: false, error: 'agent_not_running' });
      expect(spawn).toHaveBeenCalledTimes(spawnCount);
    });

    test('markChatroomStopIntent marks idle slots after stale-state reset', async () => {
      await manager.ensureRunning(createOpts());
      const slot = manager.getSlot(CHATROOM_ID, ROLE)!;
      slot.state = 'idle';
      slot.pid = undefined;

      manager.markChatroomStopIntent(CHATROOM_ID, 'user.stop');

      expect(manager.isStopRequested(CHATROOM_ID, ROLE)).toBe(true);
    });
  });

  // ── stop ──────────────────────────────────────────────────────────────

  describe('stop', () => {
    test('running → stopping → idle: delegates to service.stop, emits exit event, clears disk', async () => {
      await manager.ensureRunning(createOpts());

      const service = deps.agentServices.get('opencode-sdk')!;

      const result = await manager.stop({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        reason: 'user.stop',
      });

      expect(result).toEqual({ success: true });
      expect(service.stop).toHaveBeenCalledWith(PID);
      expect(service.untrack).toHaveBeenCalledWith(PID);
      const killCalls = vi.mocked(deps.processes.kill).mock.calls.filter(([, sig]) => sig !== 0);
      expect(killCalls).toHaveLength(0);

      const slot = manager.getSlot(CHATROOM_ID, ROLE);
      expect(slot!.state).toBe('idle');
      expect(slot!.pid).toBeUndefined();

      expect(deps.persistence.clearAgentPid).toHaveBeenCalledWith(
        'test-machine',
        CHATROOM_ID,
        ROLE,
        '/tmp/test'
      );
    });

    test('doStop falls back to direct kill when harness service is not registered', async () => {
      await manager.ensureRunning(createOpts());
      const slot = manager.getSlot(CHATROOM_ID, ROLE)!;
      slot.harness = 'cursor-sdk';

      let killed = false;
      (deps.processes.kill as ReturnType<typeof vi.fn>).mockImplementation(
        (pid: number, sig: string | number) => {
          if (sig === 0 && killed) throw new Error('ESRCH');
          if (sig === 'SIGTERM') killed = true;
        }
      );

      const service = deps.agentServices.get('opencode-sdk')!;
      const result = await manager.stop({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        reason: 'daemon.shutdown',
      });

      expect(result).toEqual({ success: true });
      expect(deps.processes.kill).toHaveBeenCalledWith(-PID, 'SIGTERM');
      expect(service.stop).not.toHaveBeenCalled();
      expect(service.untrack).toHaveBeenCalledWith(PID);
    });

    test('already idle: returns success and notifies backend for cleanup', async () => {
      const result = await manager.stop({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        reason: 'user.stop',
      });

      expect(result).toEqual({ success: true });

      expect(deps.logEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: 'test-session',
          machineId: 'test-machine',
          chatroomId: CHATROOM_ID,
          role: ROLE,
          pid: 0,
          stopReason: 'user.stop',
        })
      );

      expect(deps.lifecycleOutbox.enqueue).toHaveBeenCalledWith({
        kind: 'exited',
        chatroomId: CHATROOM_ID,
        role: ROLE,
        pid: 0,
        stopReason: 'user.stop',
        revisionKey: expect.stringMatching(/^exited:/),
        emittedAt: expect.any(Number),
      });
      const enqueuedFact = vi.mocked(deps.lifecycleOutbox.enqueue).mock.calls.at(-1)?.[0];
      expect(enqueuedFact).not.toHaveProperty('sessionId');
      expect(enqueuedFact).not.toHaveProperty('machineId');
    });

    test('already idle with event PID: attempts to kill the process and reports exit with that PID', async () => {
      const result = await manager.stop({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        reason: 'user.stop',
        pid: 12345,
      });

      expect(result).toEqual({ success: true });

      // Should attempt to kill the event PID
      expect(deps.processes.kill).toHaveBeenCalledWith(12345, 'SIGTERM');

      // Should report exit with the event PID, not 0
      expect(deps.logEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          pid: 12345,
          stopReason: 'user.stop',
        })
      );
    });

    test('already idle without event PID: reports exit with pid 0 (backward compat)', async () => {
      const result = await manager.stop({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        reason: 'user.stop',
      });

      expect(result).toEqual({ success: true });

      // Should report exit with pid 0 (no PID available)
      expect(deps.logEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          pid: 0,
          stopReason: 'user.stop',
        })
      );
    });

    test('concurrent stop calls: second awaits first', async () => {
      await manager.ensureRunning(createOpts());

      const service = deps.agentServices.get('opencode-sdk')!;
      let stopResolve: () => void;
      const stopGate = new Promise<void>((resolve) => {
        stopResolve = resolve;
      });
      (service.stop as ReturnType<typeof vi.fn>).mockImplementation(async () => {
        (
          deps.processes.kill as typeof deps.processes.kill & { markDead: (pid: number) => void }
        ).markDead(PID);
        await stopGate;
      });

      const p1 = manager.stop({ chatroomId: CHATROOM_ID, role: ROLE, reason: 'user.stop' });
      const p2 = manager.stop({ chatroomId: CHATROOM_ID, role: ROLE, reason: 'user.stop' });

      stopResolve!();
      const [r1, r2] = await Promise.all([p1, p2]);

      expect(r1).toEqual({ success: true });
      expect(r2).toEqual({ success: true });
      expect(service.stop).toHaveBeenCalledTimes(1);
    });

    test('stop + onExit callback does NOT produce duplicate exit events', async () => {
      // This tests the fix for the double agent.exited bug:
      // When stop() kills a process, the onExit callback also fires.
      // Only ONE log event should be made (from doStop), not two.
      await manager.ensureRunning(createOpts());

      // Capture the onExit callback registered during spawn
      const service = deps.agentServices.get('opencode-sdk')!;
      const spawnMockResult = (service.spawn as ReturnType<typeof vi.fn>).mock.results[0].value;
      const resolvedSpawn = await spawnMockResult;
      const registeredOnExit = (resolvedSpawn.onExit as ReturnType<typeof vi.fn>).mock
        .calls[0]?.[0];

      // Reset the log event mock to track calls from here
      (deps.logEvent as ReturnType<typeof vi.fn>).mockClear();

      // service.stop may trigger onExit while doStop owns the lifecycle
      (service.stop as ReturnType<typeof vi.fn>).mockImplementation(async () => {
        (
          deps.processes.kill as typeof deps.processes.kill & { markDead: (pid: number) => void }
        ).markDead(PID);
        if (registeredOnExit) {
          registeredOnExit({ code: null, signal: 'SIGTERM' });
        }
      });

      await manager.stop({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        reason: 'user.stop',
      });

      // Count all log event calls — should be exactly 1 (from doStop only)
      // Before the fix, handleExit would also fire, producing 2 calls
      await vi.waitFor(() => expect(deps.logEvent).toHaveBeenCalledTimes(1));
    });

    test('a harness stop that never resolves is force-killed after STOPPING_TIMEOUT_MS and releases the tail', async () => {
      vi.useFakeTimers();
      try {
        await manager.ensureRunning(createOpts());
        const service = deps.agentServices.get('opencode-sdk')!;
        (service.stop as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));

        const serialized = manager.runSerializedForAgent(
          { chatroomId: CHATROOM_ID, role: ROLE, workingDir: '/tmp/test' },
          () =>
            manager.stop({
              chatroomId: CHATROOM_ID,
              role: ROLE,
              reason: 'user.stop',
              workingDir: '/tmp/test',
            })
        );

        await vi.advanceTimersByTimeAsync(STOPPING_TIMEOUT_MS);

        await expect(serialized).resolves.toEqual({ success: true });
        await expect(manager.whenTurnEndsIdle()).resolves.toBeUndefined();

        expect(deps.processes.kill).toHaveBeenCalledWith(-PID, 'SIGTERM');
        expect(deps.lifecycleOutbox.enqueue).toHaveBeenCalledWith(
          expect.objectContaining({ kind: 'exited', pid: PID })
        );
        const slot = manager.getSlot(CHATROOM_ID, ROLE);
        expect(slot?.state).toBe('idle');
        expect(slot?.pid).toBeUndefined();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('clearStuckStoppingSlot', () => {
    test('force-clears stopping slot older than timeout and records exit', async () => {
      await manager.ensureRunning(createOpts());
      const slot = manager.getSlot(CHATROOM_ID, ROLE)!;
      slot.state = 'stopping';
      slot.stoppingSince = Date.now() - 31_000;
      slot.pendingOperation = new Promise(() => {});

      (deps.logEvent as ReturnType<typeof vi.fn>).mockClear();

      const cleared = await manager.clearStuckStoppingSlot(CHATROOM_ID, ROLE);

      expect(cleared).toBe(true);
      expect(slot.state).toBe('idle');
      expect(slot.pid).toBeUndefined();
      expect(slot.stoppingSince).toBeUndefined();
      expect(deps.persistence.clearAgentPid).toHaveBeenCalledWith(
        'test-machine',
        CHATROOM_ID,
        ROLE,
        '/tmp/test'
      );
      expect(deps.logEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'agent.stopTimeout',
          chatroomId: CHATROOM_ID,
          role: ROLE,
          pid: PID,
          durationMs: expect.any(Number),
        })
      );
      expect(deps.logEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'agent.exited',
          chatroomId: CHATROOM_ID,
          role: ROLE,
          pid: PID,
          stopReason: 'daemon.stop_timeout',
          signal: 'SIGKILL',
        })
      );
    });

    test('clearing stale stop intent does not let a task nudge respawn the agent', async () => {
      await manager.ensureRunning(createOpts());
      const slot = manager.getSlot(CHATROOM_ID, ROLE)!;
      manager.markStopIntent(CHATROOM_ID, ROLE, 'user.stop', slot.pid);
      slot.state = 'stopping';
      slot.stoppingSince = Date.now() - 31_000;

      const cleared = await manager.clearStuckStoppingSlot(CHATROOM_ID, ROLE, {
        clearStopIntent: true,
      });

      expect(cleared).toBe(true);
      expect(manager.isStopRequested(CHATROOM_ID, ROLE)).toBe(false);
      const result = await manager.ensureRunning(
        createOpts({ reason: AgentStartReasonCode.PLATFORM_TASK_MONITOR_NUDGE })
      );
      expect(result).toMatchObject({ success: false, error: 'agent_not_running' });
    });

    test('preserves a new stop intent requested during force-clear cleanup', async () => {
      await manager.ensureRunning(createOpts());
      const slot = manager.getSlot(CHATROOM_ID, ROLE)!;
      manager.markStopIntent(CHATROOM_ID, ROLE, 'user.stop', slot.pid);
      slot.state = 'stopping';
      slot.stoppingSince = Date.now() - 31_000;

      let finishPidCleanup!: () => void;
      const pidCleanup = new Promise<void>((resolve) => {
        finishPidCleanup = resolve;
      });
      (deps.persistence.clearAgentPid as ReturnType<typeof vi.fn>).mockReturnValueOnce(pidCleanup);

      const clearing = manager.clearStuckStoppingSlot(CHATROOM_ID, ROLE, {
        clearStopIntent: true,
      });
      await vi.waitFor(() => expect(slot.state).toBe('idle'));

      manager.markStopIntent(CHATROOM_ID, ROLE, 'user.stop');
      finishPidCleanup();
      await clearing;

      expect(manager.isStopRequested(CHATROOM_ID, ROLE)).toBe(true);
      expect(slot.expectedStopReason).toBe('user.stop');
    });

    test('does not clear stopping slot within timeout window', async () => {
      await manager.ensureRunning(createOpts());
      const slot = manager.getSlot(CHATROOM_ID, ROLE)!;
      slot.state = 'stopping';
      slot.stoppingSince = Date.now() - 5_000;

      const cleared = await manager.clearStuckStoppingSlot(CHATROOM_ID, ROLE);

      expect(cleared).toBe(false);
      expect(slot.state).toBe('stopping');
    });

    test('force-clear supersedes in-flight doStop so late completion does not wipe revived slot', async () => {
      await manager.ensureRunning(createOpts());
      const slot = manager.getSlot(CHATROOM_ID, ROLE)!;
      const NEW_PID = 99;

      let resolveStop!: () => void;
      const hungStop = new Promise<void>((resolve) => {
        resolveStop = resolve;
      });
      const service = deps.agentServices.get('opencode-sdk')!;
      (service.stop as ReturnType<typeof vi.fn>).mockReturnValue(hungStop);

      const stopInFlight = manager.stop({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        reason: 'user.stop',
      });

      expect(slot.state).toBe('stopping');
      slot.stoppingSince = Date.now() - 31_000;

      (deps.logEvent as ReturnType<typeof vi.fn>).mockClear();

      const cleared = await manager.clearStuckStoppingSlot(CHATROOM_ID, ROLE);
      expect(cleared).toBe(true);
      expect(slot.state).toBe('idle');

      slot.state = 'running';
      slot.pid = NEW_PID;
      slot.harness = 'opencode-sdk';

      resolveStop();
      await stopInFlight;

      expect(slot.state).toBe('running');
      expect(slot.pid).toBe(NEW_PID);

      const userStopExits = getLogEventCallsByArgs(
        deps,
        (args) => args.stopReason === 'user.stop' && args.pid === PID
      );
      expect(userStopExits).toHaveLength(0);

      const timeoutExits = getLogEventCallsByArgs(
        deps,
        (args) => args.stopReason === 'daemon.stop_timeout' && args.pid === PID
      );
      expect(timeoutExits).toHaveLength(1);
    });
  });

  // ── handleExit ────────────────────────────────────────────────────────

  describe('handleExit', () => {
    test('stale PID is ignored', async () => {
      await manager.ensureRunning(createOpts());

      const service = deps.agentServices.get('opencode-sdk')!;
      (service.spawn as ReturnType<typeof vi.fn>).mockClear();

      // Simulate exit with WRONG PID — should be ignored
      manager.handleExit({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        pid: 99999, // Different from PID (42)
        code: 1,
        signal: null,
      });

      // Slot should remain running
      const slot = manager.getSlot(CHATROOM_ID, ROLE);
      expect(slot!.state).toBe('running');
      expect(slot!.pid).toBe(PID);
      expect(service.spawn).not.toHaveBeenCalled();
    });

    test('exit without harness/workingDir does not restart', async () => {
      // Manually set a slot without workingDir
      await manager.ensureRunning(createOpts());

      // Hack: remove workingDir from slot to simulate edge case
      const slot = manager.getSlot(CHATROOM_ID, ROLE)!;
      slot.workingDir = undefined;

      const service = deps.agentServices.get('opencode-sdk')!;
      (service.spawn as ReturnType<typeof vi.fn>).mockClear();

      manager.handleExit({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        pid: PID,
        code: 1,
        signal: null,
      });

      // Should NOT restart since workingDir is missing
      // Wait a tick for any async work
      await new Promise((r) => setTimeout(r, 10));
      expect(service.spawn).not.toHaveBeenCalled();
    });

    test('crash after previous stop does not leak stale stop reason', async () => {
      await manager.ensureRunning(createOpts());

      const service = deps.agentServices.get('opencode-sdk')!;

      // Stop the agent intentionally (user.stop)
      await manager.stop({ chatroomId: CHATROOM_ID, role: ROLE, reason: 'user.stop' });

      // Restart the agent
      (service.spawn as ReturnType<typeof vi.fn>).mockClear();
      (service.spawn as ReturnType<typeof vi.fn>).mockResolvedValue({
        pid: 200,
        workingDir: '/test/work',
      });
      await manager.ensureRunning(createOpts());

      // Clear log-event mock to isolate the exit event we care about
      (deps.logEvent as ReturnType<typeof vi.fn>).mockClear();

      // Now let it crash — the stop reason should be derived from exit info,
      // NOT leaked from the previous user.stop
      manager.handleExit({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        pid: 200,
        code: 1,
        signal: null,
      });

      // Verify the log event was emitted with agent_process.crashed
      await vi.waitFor(() => {
        const exitCall = (deps.logEvent as ReturnType<typeof vi.fn>).mock.calls.find(
          (c: unknown[]) =>
            c[0] &&
            typeof c[0] === 'object' &&
            (c[0] as Record<string, unknown>).stopReason !== undefined
        );
        expect(exitCall).toBeDefined();
        expect((exitCall![0] as Record<string, unknown>).stopReason).toBe('agent_process.crashed');
      });
    });

    test('onAgentEnd with rate-limit logs still completes native turn end', async () => {
      const resumeTurn = vi.fn();
      let agentEndCb: (() => void) | undefined;
      const resumableService = {
        ...createMockService(),
        id: 'opencode-sdk',
        resumeTurn,
        spawn: vi.fn().mockResolvedValue({
          pid: PID,
          harnessSessionId: 'sess-opencode-1',
          onExit: vi.fn(),
          onOutput: vi.fn(),
          onLogLine: vi.fn(),
          onAgentEnd: vi.fn((cb: () => void) => {
            agentEndCb = cb;
          }),
        }),
      };
      deps.agentServices = new Map([['opencode-sdk', resumableService]]);
      manager = new AgentProcessManager(deps);

      await manager.ensureRunning(
        createOpts({ agentHarness: 'opencode-sdk' as EnsureRunningOpts['agentHarness'] })
      );

      const slot = manager.getSlot(CHATROOM_ID, ROLE)!;
      slot.recentLogLines = [
        '[ts] role:builder error] AI_APICallError: Rate limit exceeded. Please try again later.',
      ];

      await triggerAgentEnd(manager, agentEndCb!);

      expect(resumeTurn).not.toHaveBeenCalled();
      expect(
        getMutationCallsByArgs(
          deps,
          (args) => typeof args.error === 'string' && args.error.includes('non-retryable')
        )
      ).toHaveLength(0);
    });

    test('onAgentEnd with model load failure logs still completes native turn end', async () => {
      const resumeTurn = vi.fn();
      let agentEndCb: (() => void) | undefined;
      const resumableService = {
        ...createMockService(),
        id: 'opencode-sdk',
        resumeTurn,
        spawn: vi.fn().mockResolvedValue({
          pid: PID,
          harnessSessionId: 'sess-opencode-1',
          onExit: vi.fn(),
          onOutput: vi.fn(),
          onLogLine: vi.fn(),
          onAgentEnd: vi.fn((cb: () => void) => {
            agentEndCb = cb;
          }),
        }),
      };
      deps.agentServices = new Map([['opencode-sdk', resumableService]]);
      manager = new AgentProcessManager(deps);

      await manager.ensureRunning(
        createOpts({ agentHarness: 'opencode-sdk' as EnsureRunningOpts['agentHarness'] })
      );

      const slot = manager.getSlot(CHATROOM_ID, ROLE)!;
      slot.recentLogLines = [
        '[ts] role:builder error] Failed to load model "qwen/qwen3.6-35b-a3b". Model loading was stopped due to insufficient system resources.',
      ];

      await triggerAgentEnd(manager, agentEndCb!);

      expect(resumeTurn).not.toHaveBeenCalled();
      expect(
        getMutationCallsByArgs(
          deps,
          (args) => typeof args.error === 'string' && args.error.includes('Failed to load model')
        )
      ).toHaveLength(0);
    });
  });

  // ── listActive ────────────────────────────────────────────────────────

  describe('listActive', () => {
    test('returns running and spawning slots', async () => {
      await manager.ensureRunning(createOpts());
      await manager.ensureRunning(createOpts({ chatroomId: 'other-room', role: 'architect' }));

      const active = manager.listActive();
      expect(active).toHaveLength(2);
      expect(active.map((a) => a.role)).toContain('builder');
      expect(active.map((a) => a.role)).toContain('architect');
    });

    test('does not include idle slots', async () => {
      // Create and then exit an agent
      await manager.ensureRunning(createOpts());
      manager.handleExit({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        pid: PID,
        code: 1,
        signal: null,
      });

      // Wait for the restart attempt to complete (or fail due to spawning)
      await new Promise((r) => setTimeout(r, 50));

      // The slot might be running again due to auto-restart. Let's check differently:
      // Just verify listActive works
      const active = manager.listActive();
      for (const entry of active) {
        expect(['running', 'spawning']).toContain(entry.slot.state);
      }
    });
  });

  // ── nativeTurnPhase transitions ───────────────────────────────────────

  describe('nativeTurnPhase', () => {
    test.each(NATIVE_DIRECT_HARNESS_NAMES)(
      'spawn sets nativeTurnPhase to idle for %s',
      async (harness) => {
        const { service } = createNativeSdkService(harness);
        deps.agentServices = new Map([[harness, service]]);
        manager = new AgentProcessManager(deps);

        await manager.ensureRunning(
          createOpts({ agentHarness: harness as EnsureRunningOpts['agentHarness'] })
        );

        const slot = manager.getSlot(CHATROOM_ID, ROLE);
        expect(slot?.nativeTurnPhase).toBe('idle');
      }
    );

    test.each(NATIVE_DIRECT_HARNESS_NAMES)(
      'resumeTurnForSlot transitions injecting → turn_in_flight for %s',
      async (harness) => {
        const { service, resumeTurn } = createNativeSdkService(harness);
        deps.agentServices = new Map([[harness, service]]);
        manager = new AgentProcessManager(deps);

        await manager.ensureRunning(
          createOpts({ agentHarness: harness as EnsureRunningOpts['agentHarness'] })
        );

        await manager.resumeTurnForSlot({
          chatroomId: CHATROOM_ID,
          role: ROLE,
          prompt: 'Continue working',
        });

        const slot = manager.getSlot(CHATROOM_ID, ROLE);
        expect(resumeTurn).toHaveBeenCalled();
        expect(slot?.nativeTurnPhase).toBe('turn_in_flight');
      }
    );

    test.each(NATIVE_DIRECT_HARNESS_NAMES)(
      'resumeTurnForSlot sets idle on failure for %s',
      async (harness) => {
        const resumeTurn = vi.fn().mockRejectedValue(new Error('connection lost'));
        const onAgentEndRegistrar = vi.fn();
        const service = {
          ...createMockService(),
          id: harness,
          resumeTurn,
          spawn: vi.fn().mockResolvedValue({
            pid: PID,
            harnessSessionId: `sess-${harness}-1`,
            onExit: vi.fn(),
            onOutput: vi.fn(),
            onAgentEnd: onAgentEndRegistrar,
          }),
        };
        deps.agentServices = new Map([[harness, service]]);
        manager = new AgentProcessManager(deps);

        await manager.ensureRunning(
          createOpts({ agentHarness: harness as EnsureRunningOpts['agentHarness'] })
        );

        await expect(
          manager.resumeTurnForSlot({
            chatroomId: CHATROOM_ID,
            role: ROLE,
            prompt: 'Continue working',
          })
        ).rejects.toThrow('connection lost');

        const slot = manager.getSlot(CHATROOM_ID, ROLE);
        expect(slot?.nativeTurnPhase).toBe('idle');
      }
    );

    test('active native turn is reconciled as process_exited when the child exits first', async () => {
      type SpawnExitCallback = Parameters<NonNullable<SpawnResult['onExit']>>[0];
      let onExit: SpawnExitCallback | undefined;
      const turnEnded = vi.fn(async () => undefined);
      const service = {
        ...createMockService(),
        id: 'opencode-sdk',
        resumeTurn: vi.fn().mockResolvedValue(undefined),
        spawn: vi.fn().mockResolvedValue({
          pid: PID,
          harnessSessionId: 'sess-opencode-1',
          onExit: (cb: SpawnExitCallback) => {
            onExit = cb;
          },
          onOutput: vi.fn(),
        }),
      };
      deps.agentServices = new Map([['opencode-sdk', service]]);
      manager = new AgentProcessManager(deps);
      manager.subscribeAgentTurnEnded(turnEnded);

      await manager.ensureRunning(
        createOpts({ agentHarness: 'opencode-sdk' as EnsureRunningOpts['agentHarness'] })
      );
      await manager.resumeTurnForSlot({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        prompt: 'Continue working',
      });

      onExit?.({
        code: 1,
        signal: null,
        context: { machineId: 'test-machine', chatroomId: CHATROOM_ID, role: ROLE },
      });
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(manager.getSlot(CHATROOM_ID, ROLE)?.nativeTurnPhase).not.toBe('turn_in_flight');
      expect(turnEnded).not.toHaveBeenCalled();
    });

    test('unexpected native exit reports PID and session identity after exit guards', async () => {
      type SpawnExitCallback = Parameters<NonNullable<SpawnResult['onExit']>>[0];
      let onExit: SpawnExitCallback | undefined;
      const service = {
        ...createMockService(),
        id: 'opencode-sdk',
        spawn: vi.fn().mockResolvedValue({
          pid: PID,
          harnessSessionId: 'sess-loss-1',
          onExit: (cb: SpawnExitCallback) => {
            onExit = cb;
          },
          onOutput: vi.fn(),
        }),
      };
      deps.agentServices = new Map([['opencode-sdk', service]]);
      manager = new AgentProcessManager(deps);
      const onSessionLost = vi.fn();
      manager.subscribeAgentSessionLost(onSessionLost);
      await manager.ensureRunning(
        createOpts({ agentHarness: 'opencode-sdk' as EnsureRunningOpts['agentHarness'] })
      );
      onExit?.({
        code: 1,
        signal: null,
        context: { machineId: 'test-machine', chatroomId: CHATROOM_ID, role: ROLE },
      });
      expect(onSessionLost).toHaveBeenCalledWith({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        pid: PID,
        harnessSessionId: 'sess-loss-1',
      });
    });

    test('stale exit callback for an old PID does not notify or reset the replacement slot', async () => {
      await manager.ensureRunning(createOpts());
      const onSessionLost = vi.fn();
      manager.subscribeAgentSessionLost(onSessionLost);
      await manager.handleExit({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        workingDir: '/tmp/test',
        pid: PID + 1,
        code: 1,
        signal: null,
      } as never);
      expect(onSessionLost).not.toHaveBeenCalled();
      expect(manager.getSlot(CHATROOM_ID, ROLE)?.pid).toBe(PID);
    });

    test('native turn-end waits for an async handler disposition before resetting nativeTurnPhase', async () => {
      type TurnResultCallback = Parameters<NonNullable<SpawnResult['onTurnResult']>>[0];
      let turnResultCb: TurnResultCallback | undefined;
      const service = {
        ...createMockService(),
        id: 'opencode-sdk',
        resumeTurn: vi.fn().mockResolvedValue(undefined),
        spawn: vi.fn().mockResolvedValue({
          pid: PID,
          harnessSessionId: 'sess-opencode-1',
          onExit: vi.fn(),
          onOutput: vi.fn(),
          onTurnResult: (cb: TurnResultCallback) => {
            turnResultCb = cb;
          },
        }),
      };
      deps.agentServices = new Map([['opencode-sdk', service]]);
      manager = new AgentProcessManager(deps);

      await manager.ensureRunning(
        createOpts({ agentHarness: 'opencode-sdk' as EnsureRunningOpts['agentHarness'] })
      );
      await manager.resumeTurnForSlot({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        prompt: 'Continue working',
      });
      expect(manager.getSlot(CHATROOM_ID, ROLE)?.nativeTurnPhase).toBe('turn_in_flight');

      let resolveDisposition!: (disposition: { kind: 'release-slot' }) => void;
      const dispositionGate = new Promise<{ kind: 'release-slot' }>((resolve) => {
        resolveDisposition = resolve;
      });
      manager.subscribeAgentTurnEnded(() => dispositionGate);

      turnResultCb?.({ turnId: 'turn-1', status: 'failed', source: 'test', error: 'boom' });
      await new Promise((resolve) => setTimeout(resolve, 10));

      // The async handler is still pending — the slot must not reset early.
      expect(manager.getSlot(CHATROOM_ID, ROLE)?.nativeTurnPhase).toBe('turn_in_flight');

      resolveDisposition({ kind: 'release-slot' });
      await manager.whenTurnEndsIdle();

      expect(manager.getSlot(CHATROOM_ID, ROLE)?.nativeTurnPhase).toBe('idle');
    });

    test('a failed native turn with no release disposition preserves turn_in_flight', async () => {
      type TurnResultCallback = Parameters<NonNullable<SpawnResult['onTurnResult']>>[0];
      let turnResultCb: TurnResultCallback | undefined;
      const service = {
        ...createMockService(),
        id: 'opencode-sdk',
        resumeTurn: vi.fn().mockResolvedValue(undefined),
        spawn: vi.fn().mockResolvedValue({
          pid: PID,
          harnessSessionId: 'sess-opencode-1',
          onExit: vi.fn(),
          onOutput: vi.fn(),
          onTurnResult: (cb: TurnResultCallback) => {
            turnResultCb = cb;
          },
        }),
      };
      deps.agentServices = new Map([['opencode-sdk', service]]);
      manager = new AgentProcessManager(deps);

      await manager.ensureRunning(
        createOpts({ agentHarness: 'opencode-sdk' as EnsureRunningOpts['agentHarness'] })
      );
      await manager.resumeTurnForSlot({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        prompt: 'Continue working',
      });

      manager.subscribeAgentTurnEnded(async () => undefined);

      turnResultCb?.({ turnId: 'turn-1', status: 'failed', source: 'test', error: 'boom' });
      await manager.whenTurnEndsIdle();

      expect(manager.getSlot(CHATROOM_ID, ROLE)?.nativeTurnPhase).toBe('turn_in_flight');
    });

    test('a turn that settles before resumeTurn resolves stays idle', async () => {
      type TurnResultCallback = Parameters<NonNullable<SpawnResult['onTurnResult']>>[0];
      let turnResultCb: TurnResultCallback | undefined;
      const service = {
        ...createMockService(),
        id: 'opencode-sdk',
        resumeTurn: vi.fn(async () => {
          // A fast harness can answer the prompt and emit its completion in the same read;
          // wait for that completion's cleanup before returning from resumeTurn.
          turnResultCb?.({
            turnId: 'turn-early',
            status: 'completed',
            source: 'test.early-completion',
          });
          await manager.whenTurnEndsIdle();
        }),
        spawn: vi.fn().mockResolvedValue({
          pid: PID,
          harnessSessionId: 'sess-opencode-early',
          onExit: vi.fn(),
          onOutput: vi.fn(),
          onTurnResult: (cb: TurnResultCallback) => {
            turnResultCb = cb;
          },
        }),
      };
      deps.agentServices = new Map([['opencode-sdk', service]]);
      manager = new AgentProcessManager(deps);

      await manager.ensureRunning(
        createOpts({ agentHarness: 'opencode-sdk' as EnsureRunningOpts['agentHarness'] })
      );
      await manager.resumeTurnForSlot({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        prompt: 'Continue working',
      });

      expect(manager.getSlot(CHATROOM_ID, ROLE)?.nativeTurnPhase).toBe('idle');
    });
  });

  // ── resumeTurnForSlot failures ───────────────────────────────────────

  describe('resumeTurnForSlot failures', () => {
    test('rejects with AgentNotRunningError when no slot is running', async () => {
      await expect(
        manager.resumeTurnForSlot({
          chatroomId: CHATROOM_ID,
          role: ROLE,
          prompt: 'Continue working',
        })
      ).rejects.toMatchObject({
        _tag: 'AgentNotRunningError',
        message: `No running agent for ${ROLE}@${CHATROOM_ID}`,
      });
    });

    test('rejects with ResumeTurnUnsupportedError when the harness has no resumeTurn', async () => {
      await manager.ensureRunning(createOpts());

      await expect(
        manager.resumeTurnForSlot({
          chatroomId: CHATROOM_ID,
          role: ROLE,
          prompt: 'Continue working',
        })
      ).rejects.toMatchObject({
        _tag: 'ResumeTurnUnsupportedError',
        message: 'Harness opencode-sdk does not support resumeTurn',
      });
    });

    test('rejects with TurnResumeError carrying the harness cause and resets the phase', async () => {
      const cause = new Error('connection lost');
      const service = {
        ...createMockService(),
        resumeTurn: vi.fn().mockRejectedValue(cause),
      };
      deps.agentServices = new Map([['opencode-sdk', service]]);
      manager = new AgentProcessManager(deps);
      await manager.ensureRunning(createOpts());

      await expect(
        manager.resumeTurnForSlot({
          chatroomId: CHATROOM_ID,
          role: ROLE,
          prompt: 'Continue working',
        })
      ).rejects.toMatchObject({ _tag: 'TurnResumeError', message: 'connection lost', cause });

      expect(manager.getSlot(CHATROOM_ID, ROLE)?.nativeTurnPhase).toBe('idle');
    });
  });

  // ── spawn callback failure logging ───────────────────────────────────

  describe('spawn callback failure logging', () => {
    test('logs a warning when onExit reconciliation rejects', async () => {
      type SpawnExitCallback = Parameters<NonNullable<SpawnResult['onExit']>>[0];
      let onExit: SpawnExitCallback | undefined;
      const service = {
        ...createMockService(),
        id: 'opencode-sdk',
        untrack: vi.fn(() => {
          throw new Error('untrack exploded');
        }),
        spawn: vi.fn().mockResolvedValue({
          pid: PID,
          harnessSessionId: 'sess-opencode-1',
          onExit: (cb: SpawnExitCallback) => {
            onExit = cb;
          },
          onOutput: vi.fn(),
        }),
      };
      deps.agentServices = new Map([['opencode-sdk', service]]);
      manager = new AgentProcessManager(deps);
      await manager.ensureRunning(createOpts());

      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      try {
        onExit?.({
          code: 1,
          signal: null,
          context: { machineId: 'test-machine', chatroomId: CHATROOM_ID, role: ROLE },
        });

        await vi.waitFor(() =>
          expect(warn).toHaveBeenCalledWith(
            `[AgentProcessManager] process-exit reconciliation failed for ${ROLE}@${CHATROOM_ID}: untrack exploded`
          )
        );
      } finally {
        warn.mockRestore();
      }
    });

    test('logs a warning when the turn-end callback rejects', async () => {
      const { service, onAgentEndRegistrar } = createNativeSdkService('opencode-sdk');
      deps.agentServices = new Map([['opencode-sdk', service]]);
      manager = new AgentProcessManager(deps);
      await manager.ensureRunning(
        createOpts({ agentHarness: 'opencode-sdk' as EnsureRunningOpts['agentHarness'] })
      );
      manager.subscribeAgentTurnEnded(async () => {
        throw new Error('handler exploded');
      });
      const agentEndCb = onAgentEndRegistrar.mock.calls[0][0] as () => void;

      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      try {
        agentEndCb();

        await vi.waitFor(() =>
          expect(warn).toHaveBeenCalledWith(
            `[AgentProcessManager] turn-end handling failed for ${ROLE}@${CHATROOM_ID}: handler exploded`
          )
        );
      } finally {
        warn.mockRestore();
      }
    });
  });

  // ── hasServedTurn ─────────────────────────────────────────────────────

  describe('hasServedTurn', () => {
    test.each(NATIVE_DIRECT_HARNESS_NAMES)(
      'spawn starts the session with hasServedTurn false for %s',
      async (harness) => {
        const { service } = createNativeSdkService(harness);
        deps.agentServices = new Map([[harness, service]]);
        manager = new AgentProcessManager(deps);

        await manager.ensureRunning(
          createOpts({ agentHarness: harness as EnsureRunningOpts['agentHarness'] })
        );

        expect(manager.getSlot(CHATROOM_ID, ROLE)?.hasServedTurn).toBe(false);
      }
    );

    test.each(NATIVE_DIRECT_HARNESS_NAMES)(
      'resumeTurnForSlot marks the session as having served a turn for %s',
      async (harness) => {
        const { service } = createNativeSdkService(harness);
        deps.agentServices = new Map([[harness, service]]);
        manager = new AgentProcessManager(deps);

        await manager.ensureRunning(
          createOpts({ agentHarness: harness as EnsureRunningOpts['agentHarness'] })
        );
        await manager.resumeTurnForSlot({
          chatroomId: CHATROOM_ID,
          role: ROLE,
          prompt: 'Continue working',
        });

        expect(manager.getSlot(CHATROOM_ID, ROLE)?.hasServedTurn).toBe(true);
      }
    );

    test('a failed resumeTurn still marks the session as having served a turn', async () => {
      const service = {
        ...createMockService(),
        id: 'opencode-sdk',
        resumeTurn: vi.fn().mockRejectedValue(new Error('connection lost')),
        spawn: vi.fn().mockResolvedValue({
          pid: PID,
          harnessSessionId: 'sess-opencode-1',
          onExit: vi.fn(),
          onOutput: vi.fn(),
        }),
      };
      deps.agentServices = new Map([['opencode-sdk', service]]);
      manager = new AgentProcessManager(deps);
      await manager.ensureRunning(
        createOpts({ agentHarness: 'opencode-sdk' as EnsureRunningOpts['agentHarness'] })
      );

      await expect(
        manager.resumeTurnForSlot({
          chatroomId: CHATROOM_ID,
          role: ROLE,
          prompt: 'Continue working',
        })
      ).rejects.toThrow('connection lost');

      expect(manager.getSlot(CHATROOM_ID, ROLE)?.hasServedTurn).toBe(true);
    });

    test('a respawn after a served turn starts a fresh session with hasServedTurn false', async () => {
      const { service } = createNativeSdkService('opencode-sdk');
      deps.agentServices = new Map([['opencode-sdk', service]]);
      manager = new AgentProcessManager(deps);
      await manager.ensureRunning(
        createOpts({ agentHarness: 'opencode-sdk' as EnsureRunningOpts['agentHarness'] })
      );
      await manager.resumeTurnForSlot({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        prompt: 'Continue working',
      });
      expect(manager.getSlot(CHATROOM_ID, ROLE)?.hasServedTurn).toBe(true);

      await manager.stop({ chatroomId: CHATROOM_ID, role: ROLE, reason: 'user.stop' });
      const restarted = await manager.ensureRunning(
        createOpts({ agentHarness: 'opencode-sdk' as EnsureRunningOpts['agentHarness'] })
      );

      expect(restarted.success).toBe(true);
      expect(manager.getSlot(CHATROOM_ID, ROLE)?.hasServedTurn).toBe(false);
    });
  });

  // ── exitRetryQueue ────────────────────────────────────────────────────

  describe('exitRetryQueue', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    test('queues exit event for retry when recordAgentExited fails in handleExit', async () => {
      const logEvent = vi.fn().mockResolvedValue(undefined);
      // Allow first spawn, then block restarts
      const shouldAllowSpawn = vi
        .fn()
        .mockReturnValueOnce({ allowed: true }) // first spawn succeeds
        .mockReturnValue({ allowed: false, retryAfterMs: 60_000 }); // no restarts

      const localDeps = createDeps({
        backend: {
          query: vi.fn().mockResolvedValue({
            prompt: true,
            rolePrompt: 'You are a builder',
            initialMessage: 'Start working',
          }),
          mutation: mockBackendMutation({}),
        },
        logEvent,
        spawning: {
          shouldAllowSpawn,
          wouldAllowSpawn: vi.fn().mockReturnValue({ allowed: true }),
        },
      });
      const localManager = new AgentProcessManager(localDeps);

      // Spawn agent
      const result = await localManager.ensureRunning(createOpts());
      expect(result.success).toBe(true);

      // recordAgentExited fails on the next call
      logEvent.mockRejectedValueOnce(new Error('fetch failed'));

      const callsBeforeExit = logEvent.mock.calls.length;

      // Trigger exit
      localManager.handleExit({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        pid: PID,
        code: 0,
        signal: null,
      });

      // Let the promise rejection propagate
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      // recordAgentExited was attempted (and failed)
      expect(logEvent.mock.calls.length).toBeGreaterThanOrEqual(callsBeforeExit + 1);

      // Advance timers to trigger retry — retry should succeed now (mock returns resolved)
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.resolve();
      await Promise.resolve();

      // Verify a retry was attempted (at least one more mutation call)
      expect(logEvent.mock.calls.length).toBeGreaterThan(callsBeforeExit + 1);
    });

    test('removes item from retry queue on successful retry', async () => {
      const logEvent = vi.fn();
      // First: spawn-related mutations succeed
      const localDeps = createDeps({
        backend: {
          query: vi.fn().mockResolvedValue({
            prompt: true,
            rolePrompt: 'You are a builder',
            initialMessage: 'Start working',
          }),
          mutation: mockBackendMutation({}),
        },
        logEvent,
      });
      const localManager = new AgentProcessManager(localDeps);

      await localManager.ensureRunning(createOpts());

      // recordAgentExited fails first time
      logEvent.mockRejectedValueOnce(new Error('fetch failed'));

      localManager.handleExit({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        pid: PID,
        code: 0,
        signal: null,
      });
      await Promise.resolve();
      await Promise.resolve();

      // Now retry succeeds
      logEvent.mockResolvedValueOnce(undefined);
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.resolve();
      await Promise.resolve();

      // After success, the timer should stop (advancing again won't trigger more mutations)
      const callCountAfterSuccess = logEvent.mock.calls.length;
      logEvent.mockResolvedValueOnce(undefined); // would be called if timer still running
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.resolve();

      // No additional calls — timer was stopped
      expect(logEvent.mock.calls.length).toBe(callCountAfterSuccess);
    });

    test('keeps item in retry queue when retry also fails', async () => {
      const logEvent = vi.fn();
      const localDeps = createDeps({
        backend: {
          query: vi.fn().mockResolvedValue({
            prompt: true,
            rolePrompt: 'You are a builder',
            initialMessage: 'Start working',
          }),
          mutation: mockBackendMutation({}),
        },
        logEvent,
      });
      const localManager = new AgentProcessManager(localDeps);

      await localManager.ensureRunning(createOpts());

      // Initial recordAgentExited fails
      logEvent.mockRejectedValueOnce(new Error('fetch failed'));
      localManager.handleExit({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        pid: PID,
        code: 0,
        signal: null,
      });
      await Promise.resolve();
      await Promise.resolve();

      const callsAfterFirstFail = logEvent.mock.calls.length;

      // Retry also fails
      logEvent.mockRejectedValueOnce(new Error('still offline'));
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.resolve();
      await Promise.resolve();

      // A retry was attempted (mutation called again)
      expect(logEvent.mock.calls.length).toBeGreaterThan(callsAfterFirstFail);

      // Retry second time succeeds
      logEvent.mockResolvedValueOnce(undefined);
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.resolve();
      await Promise.resolve();

      // Timer should stop now
      const callCountAfterSecondSuccess = logEvent.mock.calls.length;
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.resolve();
      expect(logEvent.mock.calls.length).toBe(callCountAfterSecondSuccess);
    });

    test('queues multiple failed exit events independently', async () => {
      const logEvent = vi.fn();
      const localDeps = createDeps({
        backend: {
          query: vi.fn().mockResolvedValue({
            prompt: true,
            rolePrompt: 'You are a builder',
            initialMessage: 'Start working',
          }),
          mutation: mockBackendMutation({}),
        },
        logEvent,
      });
      const localManager = new AgentProcessManager(localDeps);

      // Spawn two agents
      await localManager.ensureRunning(createOpts({ chatroomId: 'room-1', role: 'builder' }));
      await localManager.ensureRunning(createOpts({ chatroomId: 'room-2', role: 'builder' }));

      // Both recordAgentExited calls fail
      logEvent.mockRejectedValueOnce(new Error('offline'));
      logEvent.mockRejectedValueOnce(new Error('offline'));

      localManager.handleExit({
        chatroomId: 'room-1',
        role: 'builder',
        pid: PID,
        code: 0,
        signal: null,
      });
      localManager.handleExit({
        chatroomId: 'room-2',
        role: 'builder',
        pid: PID,
        code: 0,
        signal: null,
      });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      const callsBeforeRetry = logEvent.mock.calls.length;

      // Both retries succeed
      logEvent.mockResolvedValue(undefined);
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.resolve();
      await Promise.resolve();

      // 2 additional retry calls were made
      expect(logEvent.mock.calls.length).toBeGreaterThanOrEqual(callsBeforeRetry + 2);
    });
  });
});

describe('restart orchestration with the real manager', () => {
  async function setupRestartHarness(refuseProbe = false) {
    const machineId = 'restart-real-manager';
    const workingDir = '/workspace/restart';
    const events: string[] = [];
    let tracking = false;
    let authorizationCount = 0;
    const bindingA: LaunchBinding = {
      snapshotId: 'snapshot-restart' as Id<'chatroom_agentLastSentLaunchRequests'>,
      requestId: 'request-probe',
      workspaceId: 'workspace-restart' as Id<'chatroom_workspaces'>,
    };
    const bindingB: LaunchBinding = { ...bindingA, requestId: 'request-fresh' };
    const lifecycleFacts: AgentLifecycleFact[] = [];
    const { service } = createNativeSdkService('cursor-sdk' as NativeSdkHarness);
    const baseDeps = createDeps({
      machineId,
      agentServices: new Map([['cursor-sdk', service]]),
      lifecycleOutbox: {
        enqueue: vi.fn(async (fact: AgentLifecycleFact) => {
          lifecycleFacts.push(fact);
          return { success: true as const };
        }),
      },
      backend: {
        query: vi.fn().mockResolvedValue({
          prompt: true,
          rolePrompt: 'You are a builder',
          initialMessage: 'Start working',
        }),
        mutation: vi.fn(async (fn: unknown) => {
          if (getFunctionName(fn as never) === 'machines:authorizeAgentStart') {
            if (!tracking) return { allowed: true, binding: LAUNCH_BINDING };
            events.push('authorize');
            authorizationCount += 1;
            if (refuseProbe && authorizationCount === 1) {
              return { allowed: false, reason: 'stop_in_progress' };
            }
            return {
              allowed: true,
              binding: authorizationCount === 1 ? bindingA : bindingB,
            };
          }
          return { success: true, skipped: false };
        }),
      },
    });
    const kill = baseDeps.processes.kill as ReturnType<
      typeof createLivenessAwareProcessKill
    >['kill'];
    service.spawn.mockImplementation(async () => {
      if (tracking) events.push('spawn');
      kill.markAlive(PID);
      return {
        pid: PID,
        harnessSessionId: 'sess-restart-real-manager',
        onExit: vi.fn(),
        onOutput: vi.fn(),
      };
    });
    service.stop.mockImplementation(async (pid: number) => {
      if (tracking) events.push('stop');
      kill.markDead(pid);
    });
    const manager = new AgentProcessManager(baseDeps);
    await manager.ensureRunning(
      createOpts({
        agentHarness: 'cursor-sdk',
        workingDir,
        reason: AgentStartReasonCode.USER_START,
      })
    );
    tracking = true;

    const restartLog: Record<string, unknown>[] = [];
    const restartDeps = createRestartOrchestratorDeps({
      session: {
        sessionId: 'test-session',
        machineId,
        convexUrl: 'http://test:3210',
        logEvent: vi.fn(async (event: Record<string, unknown>) => {
          restartLog.push(event);
        }),
        backend: {
          mutation: vi.fn(async () => ({ success: true })),
          query: vi.fn(async () => ({ tasks: [] })),
        },
      } as never,
      agentMgr: {
        getSlot: manager.getSlot.bind(manager),
        isProcessPidAlive: (pid: number) => manager.isProcessPidAlive(pid),
      } as never,
      runSerializedForAgent: vi.fn(async (_key, _options, operation) =>
        operation(
          {
            probeStart: (input: EnsureRunningOpts) => manager.probeStart(input),
            stopAgent: async (input: Parameters<typeof manager.stop>[0]) => {
              const result = await manager.stop(input);
              if (!result.success) throw new Error('stop failed');
              return result;
            },
            startAgent: (input: EnsureRunningOpts) => manager.ensureRunning(input),
          } as never,
          { signal: new AbortController().signal } as never
        )
      ) as never,
      nativeDelivery: {
        stopRole: vi.fn(async ({ chatroomId, role }: { chatroomId: string; role: string }) => {
          const result = await manager.stop({ chatroomId, role, reason: 'user.restart' });
          if (!result.success) throw new Error('stop failed');
          return { released: 0 };
        }),
        reconcileAfterAgentRestart: vi.fn(async () => []),
      },
      inFlight: createRestartOrchestratorInFlight(),
    });
    return {
      baseDeps,
      events,
      lifecycleFacts,
      manager,
      restartDeps,
      restartLog,
      service,
      workingDir,
      startTracking: () => {
        events.length = 0;
        lifecycleFacts.length = 0;
        authorizationCount = 0;
      },
    };
  }

  test('restart runs probe, stop, fresh authorization and spawn with the fresh binding', async () => {
    const fixture = await setupRestartHarness();
    fixture.startTracking();

    await runRestartOrchestrator(fixture.restartDeps as never, {
      chatroomId: CHATROOM_ID,
      role: ROLE,
      agentHarness: 'cursor-sdk',
      model: 'gpt-4',
      workingDir: fixture.workingDir,
      correlationId: 'corr-1',
      wantResume: false,
    });

    expect(fixture.events).toEqual(['authorize', 'stop', 'authorize', 'spawn']);
    const spawnedFact = fixture.lifecycleFacts.find((fact) => fact.kind === 'spawned');
    expect(spawnedFact).toMatchObject({
      configuration: { binding: { requestId: 'request-fresh' } },
    });
    expect(spawnedFact).not.toMatchObject({
      configuration: { binding: { requestId: 'request-probe' } },
    });
    expect(
      fixture.restartLog
        .filter((event) => event.type === 'agent.restartPhase')
        .map((event) => event.phase)
    ).toEqual(['reset', 'spawn', 'await_session', 'ready', 'deliver', 'completed']);
    expect(
      fixture.restartLog.filter((event) => event.type === 'agent.restartCompleted')
    ).toHaveLength(1);
  });

  test('restart refused at the probe leaves the live agent running', async () => {
    const fixture = await setupRestartHarness(true);
    const livePid = fixture.manager.getSlot(CHATROOM_ID, ROLE, fixture.workingDir)?.pid;
    const spawnCalls = fixture.service.spawn.mock.calls.length;
    const stopCalls = fixture.service.stop.mock.calls.length;
    fixture.startTracking();

    await runRestartOrchestrator(fixture.restartDeps as never, {
      chatroomId: CHATROOM_ID,
      role: ROLE,
      agentHarness: 'cursor-sdk',
      model: 'gpt-4',
      workingDir: fixture.workingDir,
      correlationId: 'corr-refused',
      wantResume: false,
    });

    expect(fixture.events).toEqual(['authorize']);
    expect(fixture.service.stop).toHaveBeenCalledTimes(stopCalls);
    expect(fixture.service.spawn).toHaveBeenCalledTimes(spawnCalls);
    expect(fixture.manager.getSlot(CHATROOM_ID, ROLE, fixture.workingDir)).toMatchObject({
      state: 'running',
      pid: livePid,
    });
    expect(fixture.baseDeps.processes.kill).not.toHaveBeenCalledWith(PID, 'SIGTERM');
    expect(fixture.baseDeps.processes.kill).not.toHaveBeenCalledWith(PID, 'SIGKILL');
    const phases = fixture.restartLog
      .filter((event) => event.type === 'agent.restartPhase')
      .map((event) => event.phase);
    expect(phases).toContain('failed');
    expect(phases).not.toContain('reset');

    // The real manager audits the refusal that the orchestrator returns unchanged.
    const refusedAudits = getLogEventCallsByArgs(
      fixture.baseDeps,
      (args) => args.type === 'agent.startFailed'
    );
    expect(refusedAudits).toEqual([
      expect.objectContaining({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        agentHarness: 'cursor-sdk',
        reason: AgentStartReasonCode.USER_RESTART,
        error: 'stop_in_progress',
      }),
    ]);
  });
});

describe('antigravity-sdk process-backed lifecycle', () => {
  let workingDir: string;
  let fixture: AntigravityFixtureSpawn;
  let service: AntigravitySdkAgentService;
  let manager: AgentProcessManager | undefined;

  function createAntigravityHarness(env: NodeJS.ProcessEnv) {
    const fixturePort = createAntigravityFixtureSpawn();
    const agentService = new AntigravitySdkAgentService({
      spawn: fixturePort.spawn,
      env: antigravityFixtureEnv(env),
      orphanTracker: { track: vi.fn(), untrack: vi.fn() },
    });
    return { fixture: fixturePort, service: agentService };
  }

  function buildManager(env: NodeJS.ProcessEnv = {}): {
    manager: AgentProcessManager;
    deps: AgentProcessManagerDeps;
    logSink: { write: ReturnType<typeof vi.fn> };
  } {
    const harness = createAntigravityHarness(env);
    fixture = harness.fixture;
    service = harness.service;
    const logSink = { write: vi.fn() };
    const deps = createDeps({
      agentServices: new Map([['antigravity-sdk', service]]),
      convexUrl: 'http://127.0.0.1:3210',
      processes: {
        kill: (pid: number, signal?: number | NodeJS.Signals) => {
          process.kill(pid, signal);
        },
      },
      logSink,
    });
    const created = new AgentProcessManager(deps);
    manager = created;
    return { manager: created, deps, logSink };
  }

  function logMessages(logSink: { write: ReturnType<typeof vi.fn> }): string[] {
    return logSink.write.mock.calls.map(
      (call: unknown[]) => (call[0] as { message: string }).message
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    workingDir = mkdtempSync(join(tmpdir(), 'antigravity-manager-'));
    manager = undefined;
  });

  afterEach(async () => {
    await manager
      ?.stop({ chatroomId: CHATROOM_ID, role: ROLE, reason: 'user.stop', workingDir })
      .catch(() => undefined);
    for (const child of fixture?.children ?? []) {
      if (child.exitCode === null && !child.killed) child.kill('SIGKILL');
    }
    rmSync(workingDir, { recursive: true, force: true });
  });

  test('deferred start delivers two injected turns on one PID and returns the slot to idle after each', async () => {
    const { manager, logSink } = buildManager();
    const result = await manager.ensureRunning(
      createOpts({ agentHarness: 'antigravity-sdk', model: 'gemini-4-hydrogen', workingDir })
    );

    expect(result.success).toBe(true);
    if (!result.success || result.pid === undefined) throw new Error('expected a started slot');
    const pid = result.pid;
    const slot = manager.getSlot(CHATROOM_ID, ROLE);
    expect(slot?.pid).toBe(pid);
    expect(slot?.state).toBe('running');
    expect(slot?.nativeTurnPhase).toBe('idle');
    expect(fixture.stderrLines.filter((line) => line.includes('fixture:turn'))).toEqual([]);
    expect(logMessages(logSink).filter((message) => message.includes('fixture:turn'))).toEqual([]);

    const completions: string[] = [];
    manager.subscribeAgentTurnEnded(async (event) => {
      completions.push(event.completion.status);
    });

    await manager.resumeTurnForSlot({ chatroomId: CHATROOM_ID, role: ROLE, prompt: 'first turn' });
    await vi.waitFor(() => expect(completions).toHaveLength(1));
    await manager.whenTurnEndsIdle();
    expect(manager.getSlot(CHATROOM_ID, ROLE)?.nativeTurnPhase).toBe('idle');
    expect(manager.getSlot(CHATROOM_ID, ROLE)?.pid).toBe(pid);
    expect(completions).toEqual(['completed']);

    await manager.resumeTurnForSlot({ chatroomId: CHATROOM_ID, role: ROLE, prompt: 'second turn' });
    await vi.waitFor(() => expect(completions).toHaveLength(2));
    await manager.whenTurnEndsIdle();
    expect(manager.getSlot(CHATROOM_ID, ROLE)?.nativeTurnPhase).toBe('idle');
    expect(manager.getSlot(CHATROOM_ID, ROLE)?.pid).toBe(pid);
    expect(completions).toEqual(['completed', 'completed']);
    expect(logMessages(logSink).some((message) => message.includes('fixture:turn 1'))).toBe(true);
    expect(logMessages(logSink).some((message) => message.includes('fixture:turn 2'))).toBe(true);
  });

  test('a fast ACK plus terminal in one pipe read cannot strand turn_in_flight', async () => {
    const { manager } = buildManager({ FAKE_TURN: 'fast-complete' });
    const result = await manager.ensureRunning(
      createOpts({ agentHarness: 'antigravity-sdk', model: 'gemini-4-hydrogen', workingDir })
    );
    expect(result.success).toBe(true);

    const completions: string[] = [];
    manager.subscribeAgentTurnEnded(async (event) => {
      completions.push(event.completion.status);
    });

    await manager.resumeTurnForSlot({ chatroomId: CHATROOM_ID, role: ROLE, prompt: 'fast turn' });
    await vi.waitFor(() => expect(completions).toHaveLength(1));
    await manager.whenTurnEndsIdle();

    expect(manager.getSlot(CHATROOM_ID, ROLE)?.nativeTurnPhase).toBe('idle');
    expect(completions).toEqual(['completed']);
  });

  test('a startup failure leaves no running slot', async () => {
    const { manager } = buildManager({ FAKE_START: 'exit' });
    const result = await manager.ensureRunning(
      createOpts({ agentHarness: 'antigravity-sdk', model: 'gemini-4-hydrogen', workingDir })
    );

    expect(result.success).toBe(false);
    if (result.success) throw new Error('expected a failed start');
    expect(result.error).toContain(
      'Failed to spawn agent: The Antigravity session could not start'
    );
    const slot = manager.getSlot(CHATROOM_ID, ROLE);
    expect(slot?.state).toBe('idle');
    expect(slot?.pid).toBeUndefined();
    expect(service.getTrackedProcesses()).toEqual([]);

    const child = fixture.children[0];
    await vi.waitFor(() => expect(child?.exitCode).not.toBeNull());
  });

  test('stop reaps the process and clears the slot', async () => {
    const { manager } = buildManager();
    const result = await manager.ensureRunning(
      createOpts({ agentHarness: 'antigravity-sdk', model: 'gemini-4-hydrogen', workingDir })
    );
    expect(result.success).toBe(true);
    if (!result.success || result.pid === undefined) throw new Error('expected a started slot');
    const pid = result.pid;

    const completions: string[] = [];
    manager.subscribeAgentTurnEnded(async (event) => {
      completions.push(event.completion.status);
    });

    await manager.resumeTurnForSlot({ chatroomId: CHATROOM_ID, role: ROLE, prompt: 'one turn' });
    await vi.waitFor(() => expect(completions).toHaveLength(1));
    await manager.whenTurnEndsIdle();

    const stopped = await manager.stop({
      chatroomId: CHATROOM_ID,
      role: ROLE,
      reason: 'user.stop',
    });

    expect(stopped).toEqual({ success: true });
    expect(service.getTrackedProcesses()).toEqual([]);
    expect(() => process.kill(pid, 0)).toThrow();
  });
});

describe('deepseek-sdk process-backed lifecycle', () => {
  const FAKE_PEER_PATH = fileURLToPath(
    new URL(
      '../../../infrastructure/local/harness/adapters/deepseek-sdk/fake-dsh-peer.mjs',
      import.meta.url
    )
  );
  let workingDir: string;
  let homeDir: string;
  let recordPath: string;
  let service: DeepseekSdkAgentService;
  let manager: AgentProcessManager | undefined;

  function buildManager(): { manager: AgentProcessManager; deps: AgentProcessManagerDeps } {
    service = new DeepseekSdkAgentService({
      machineId: 'test-machine',
      homeDir,
      requireLaunch: async () => ({
        launcher: FAKE_PEER_PATH,
        realPath: FAKE_PEER_PATH,
        command: process.execPath,
        argsPrefix: [FAKE_PEER_PATH],
      }),
      baseEnv: { FAKE_DSH_RECORD_PATH: recordPath },
      clientOptions: { disposeEofGraceMs: 50, disposeGraceMs: 50, shutdownTimeoutMs: 1000 },
    });
    const deps = createDeps({
      agentServices: new Map([['deepseek-sdk', service]]),
      convexUrl: 'http://127.0.0.1:3210',
      processes: {
        kill: (pid: number, signal?: number | NodeJS.Signals) => {
          process.kill(pid, signal);
        },
      },
    });
    const created = new AgentProcessManager(deps);
    manager = created;
    return { manager: created, deps };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    workingDir = mkdtempSync(join(tmpdir(), 'deepseek-manager-'));
    homeDir = mkdtempSync(join(tmpdir(), 'deepseek-manager-home-'));
    recordPath = join(homeDir, 'peer-record.json');
    manager = undefined;
  });

  afterEach(async () => {
    await manager
      ?.stop({ chatroomId: CHATROOM_ID, role: ROLE, reason: 'user.stop', workingDir })
      .catch(() => undefined);
    rmSync(workingDir, { recursive: true, force: true });
    rmSync(homeDir, { recursive: true, force: true });
  });

  test('spawns deferred, delivers one turn with one completion, and stops through shutdown', async () => {
    const { manager } = buildManager();
    const result = await manager.ensureRunning(
      createOpts({
        agentHarness: 'deepseek-sdk',
        model: 'deepseek-official/deepseek-flash',
        workingDir,
      })
    );

    expect(result.success).toBe(true);
    if (!result.success || result.pid === undefined) throw new Error('expected a started slot');
    const pid = result.pid;
    const slot = manager.getSlot(CHATROOM_ID, ROLE);
    expect(slot?.state).toBe('running');
    expect(slot?.harness).toBe('deepseek-sdk');
    expect(slot?.harnessSessionId).toEqual(expect.any(String));

    const spawnedRecord = JSON.parse(readFileSync(recordPath, 'utf8')) as {
      initialize: Record<string, unknown> | null;
      prompts: { text: string }[];
      shutdown: boolean;
    };
    expect(spawnedRecord.initialize).toMatchObject({
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      approvalRequests: true,
    });
    expect(spawnedRecord.prompts).toEqual([]);

    const completions: { status: string; source: string }[] = [];
    manager.subscribeAgentTurnEnded(async (event) => {
      completions.push({ status: event.completion.status, source: event.completion.source });
    });

    await manager.resumeTurnForSlot({
      chatroomId: CHATROOM_ID,
      role: ROLE,
      prompt: 'do the task',
    });
    await vi.waitFor(() => expect(completions).toHaveLength(1), { timeout: 5000 });
    await manager.whenTurnEndsIdle();

    expect(completions).toEqual([{ status: 'completed', source: 'deepseek-sdk.turn_end' }]);
    expect(manager.getSlot(CHATROOM_ID, ROLE)?.nativeTurnPhase).toBe('idle');
    expect(manager.getSlot(CHATROOM_ID, ROLE)?.pid).toBe(pid);

    const turnRecord = JSON.parse(readFileSync(recordPath, 'utf8')) as {
      prompts: { text: string }[];
      methods: string[];
    };
    expect(turnRecord.prompts.map((entry) => entry.text)).toEqual(['do the task']);
    expect(turnRecord.methods).not.toContain('session/query');

    const stopped = await manager.stop({
      chatroomId: CHATROOM_ID,
      role: ROLE,
      reason: 'user.stop',
      workingDir,
    });
    expect(stopped).toEqual({ success: true });
    const stoppedRecord = JSON.parse(readFileSync(recordPath, 'utf8')) as { shutdown: boolean };
    expect(stoppedRecord.shutdown).toBe(true);
    expect(service.getTrackedProcesses()).toEqual([]);
    expect(() => process.kill(pid, 0)).toThrow();
  });
});

describe('workspace presence', () => {
  let deps: AgentProcessManagerDeps;
  let manager: AgentProcessManager;

  beforeEach(() => {
    vi.clearAllMocks();
    deps = createDeps();
    manager = new AgentProcessManager(deps);
  });

  const presentBuilder = [{ chatroomId: CHATROOM_ID, role: ROLE, workingDir: '/tmp/test' }];

  function serviceMock(method: 'spawn' | 'stop') {
    return deps.agentServices.get('opencode-sdk')![method] as ReturnType<typeof vi.fn>;
  }

  function killWithDead(): { markDead: (pid: number) => void } {
    return deps.processes.kill as unknown as { markDead: (pid: number) => void };
  }

  /** A promise the test resolves by hand, to hold a spawn or stop open. */
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  }

  describe('listWorkspacePresences', () => {
    test('includes a running slot with a live pid', async () => {
      await manager.ensureRunning(createOpts());

      expect(manager.listWorkspacePresences()).toEqual(presentBuilder);
    });

    test('includes a spawning slot before its spawn resolves', async () => {
      const spawn = deferred<unknown>();
      serviceMock('spawn').mockImplementationOnce(() => spawn.promise);

      const starting = manager.ensureRunning(createOpts());
      await vi.waitFor(() => expect(manager.listWorkspacePresences()).toEqual(presentBuilder));

      spawn.resolve({ pid: PID, onExit: vi.fn(), onOutput: vi.fn(), onAgentEnd: vi.fn() });
      await starting;
    });

    test('includes a stopping slot with a live pid', async () => {
      await manager.ensureRunning(createOpts());
      const stop = deferred<undefined>();
      serviceMock('stop').mockImplementationOnce(() => stop.promise);

      const stopping = manager.stop({ chatroomId: CHATROOM_ID, role: ROLE, reason: 'user.stop' });
      await vi.waitFor(() => expect(manager.getSlot(CHATROOM_ID, ROLE)?.state).toBe('stopping'));
      expect(manager.listWorkspacePresences()).toEqual(presentBuilder);

      killWithDead().markDead(PID);
      stop.resolve(undefined);
      await stopping;
    });

    test('excludes a running slot whose pid is dead', async () => {
      await manager.ensureRunning(createOpts());
      killWithDead().markDead(PID);

      expect(manager.listWorkspacePresences()).toEqual([]);
    });

    test('excludes an idle slot after stop completes', async () => {
      await manager.ensureRunning(createOpts());
      await manager.stop({ chatroomId: CHATROOM_ID, role: ROLE, reason: 'user.stop' });

      expect(manager.getSlot(CHATROOM_ID, ROLE)?.state).toBe('idle');
      expect(manager.listWorkspacePresences()).toEqual([]);
    });

    test('excludes a slot with no workingDir', async () => {
      // The public type requires workingDir, but the runtime accepts a missing one. Cast to reach that path.
      const legacyOpts = { ...createOpts(), workingDir: undefined } as unknown as EnsureRunningOpts;
      await manager.ensureRunning(legacyOpts);

      expect(manager.getSlot(CHATROOM_ID, ROLE)?.state).toBe('running');
      expect(manager.listWorkspacePresences()).toEqual([]);
    });
  });

  describe('subscribeAgentPresenceChanged', () => {
    test('fires on a successful ensureRunning, and the handler sees the new snapshot', async () => {
      const seenCounts: number[] = [];
      const handler = vi.fn(() => seenCounts.push(manager.listWorkspacePresences().length));
      manager.subscribeAgentPresenceChanged(handler);

      await manager.ensureRunning(createOpts());

      expect(handler).toHaveBeenCalled();
      expect(seenCounts.at(-1)).toBe(1);
    });

    test('fires on process exit', async () => {
      await manager.ensureRunning(createOpts());
      const handler = vi.fn();
      manager.subscribeAgentPresenceChanged(handler);

      await manager.handleExit({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        pid: PID,
        code: 1,
        signal: null,
      });

      expect(handler).toHaveBeenCalled();
    });

    test('fires on stop, and the handler sees the slot idle', async () => {
      await manager.ensureRunning(createOpts());
      const seenCounts: number[] = [];
      manager.subscribeAgentPresenceChanged(() =>
        seenCounts.push(manager.listWorkspacePresences().length)
      );

      await manager.stop({ chatroomId: CHATROOM_ID, role: ROLE, reason: 'user.stop' });

      expect(seenCounts.length).toBeGreaterThan(0);
      expect(seenCounts.at(-1)).toBe(0);
    });

    test('fires on reset', async () => {
      await manager.ensureRunning(createOpts());
      const handler = vi.fn();
      manager.subscribeAgentPresenceChanged(handler);

      await manager.reset({ scope: 'chatroom', chatroomId: CHATROOM_ID });

      expect(handler).toHaveBeenCalled();
      expect(manager.listWorkspacePresences()).toEqual([]);
    });

    test('does not fire on the running to stopping transition', async () => {
      await manager.ensureRunning(createOpts());
      const handler = vi.fn();
      manager.subscribeAgentPresenceChanged(handler);
      const stop = deferred<undefined>();
      serviceMock('stop').mockImplementationOnce(() => stop.promise);

      const stopping = manager.stop({ chatroomId: CHATROOM_ID, role: ROLE, reason: 'user.stop' });
      await vi.waitFor(() => expect(manager.getSlot(CHATROOM_ID, ROLE)?.state).toBe('stopping'));
      expect(handler).not.toHaveBeenCalled();

      killWithDead().markDead(PID);
      stop.resolve(undefined);
      await stopping;
    });

    test('an unsubscribed handler is not called', async () => {
      const handler = vi.fn();
      const unsubscribe = manager.subscribeAgentPresenceChanged(handler);
      unsubscribe();

      await manager.ensureRunning(createOpts());

      expect(handler).not.toHaveBeenCalled();
    });

    test('a throwing handler does not stop other handlers or the caller', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const thrower = vi.fn(() => {
        throw new Error('presence handler boom');
      });
      const survivor = vi.fn();
      manager.subscribeAgentPresenceChanged(thrower);
      manager.subscribeAgentPresenceChanged(survivor);

      await expect(manager.ensureRunning(createOpts())).resolves.toMatchObject({ success: true });

      expect(thrower).toHaveBeenCalled();
      expect(survivor).toHaveBeenCalled();
      expect(warn).toHaveBeenCalled();
      warn.mockRestore();
    });
  });
});

describe('liveness sweep', () => {
  let deps: AgentProcessManagerDeps;
  let manager: AgentProcessManager;

  beforeEach(() => {
    vi.clearAllMocks();
    deps = createDeps();
    manager = new AgentProcessManager(deps);
  });

  afterEach(() => {
    manager.stopLivenessSweep();
    vi.useRealTimers();
  });

  function markDead(pid: number) {
    (deps.processes.kill as unknown as { markDead: (pid: number) => void }).markDead(pid);
  }

  function markAlive(pid: number) {
    (deps.processes.kill as unknown as { markAlive: (pid: number) => void }).markAlive(pid);
  }

  function exitedFacts() {
    return vi
      .mocked(deps.lifecycleOutbox.enqueue)
      .mock.calls.map(([fact]) => fact)
      .filter((fact) => fact.kind === 'exited');
  }

  /** A promise the test resolves by hand, to hold a spawn or stop open. */
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  }

  test('reaps a running slot whose pid is dead, through the exit path', async () => {
    await manager.ensureRunning(createOpts());
    const handler = vi.fn();
    manager.subscribeAgentPresenceChanged(handler);
    markDead(PID);

    await expect(manager.reapDeadAgentProcesses()).resolves.toBe(1);

    expect(manager.getSlot(CHATROOM_ID, ROLE)?.state).toBe('idle');
    expect(manager.getSlot(CHATROOM_ID, ROLE)?.pid).toBeUndefined();
    await vi.waitFor(() =>
      expect(exitedFacts()).toEqual([
        expect.objectContaining({ chatroomId: CHATROOM_ID, role: ROLE }),
      ])
    );
    expect(handler).toHaveBeenCalled();
  });

  test('never reaps a running slot whose pid is alive', async () => {
    await manager.ensureRunning(createOpts());
    markAlive(PID);

    await expect(manager.reapDeadAgentProcesses()).resolves.toBe(0);

    expect(manager.getSlot(CHATROOM_ID, ROLE)?.state).toBe('running');
    expect(exitedFacts()).toEqual([]);
  });

  test('does not reap a stopping slot, even when its pid is dead', async () => {
    await manager.ensureRunning(createOpts());
    const stop = deferred<undefined>();
    (
      deps.agentServices.get('opencode-sdk')!.stop as ReturnType<typeof vi.fn>
    ).mockImplementationOnce(() => stop.promise);
    const stopping = manager.stop({ chatroomId: CHATROOM_ID, role: ROLE, reason: 'user.stop' });
    await vi.waitFor(() => expect(manager.getSlot(CHATROOM_ID, ROLE)?.state).toBe('stopping'));
    markDead(PID);

    await expect(manager.reapDeadAgentProcesses()).resolves.toBe(0);

    expect(exitedFacts()).toEqual([]);
    stop.resolve(undefined);
    await stopping;
  });

  test('does not reap a spawning slot, which has no pid yet', async () => {
    const spawn = deferred<unknown>();
    (
      deps.agentServices.get('opencode-sdk')!.spawn as ReturnType<typeof vi.fn>
    ).mockImplementationOnce(() => spawn.promise);
    const starting = manager.ensureRunning(createOpts());
    await vi.waitFor(() => expect(manager.getSlot(CHATROOM_ID, ROLE)?.state).toBe('spawning'));

    await expect(manager.reapDeadAgentProcesses()).resolves.toBe(0);

    expect(manager.getSlot(CHATROOM_ID, ROLE)?.state).toBe('spawning');
    spawn.resolve({ pid: PID, onExit: vi.fn(), onOutput: vi.fn(), onAgentEnd: vi.fn() });
    await starting;
  });

  test('a failing reap is logged and does not stop the other reaps or the notification', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await manager.ensureRunning(createOpts({ chatroomId: 'chatroom-a' }));
    await manager.ensureRunning(createOpts({ chatroomId: 'chatroom-b' }));
    markDead(PID);
    const handler = vi.fn();
    manager.subscribeAgentPresenceChanged(handler);
    // The first reap in iteration order rejects. The second must still run.
    vi.spyOn(manager, 'handleExit').mockImplementationOnce(async () => {
      throw new Error('reap boom');
    });

    await expect(manager.reapDeadAgentProcesses()).resolves.toBe(1);

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('liveness reap failed'));
    expect(manager.getSlot('chatroom-a', ROLE)?.state).toBe('running');
    expect(manager.getSlot('chatroom-b', ROLE)?.state).toBe('idle');
    expect(handler).toHaveBeenCalled();
    warn.mockRestore();
  });

  test('notifies presence once even when the sweep reaps nothing', async () => {
    const handler = vi.fn();
    manager.subscribeAgentPresenceChanged(handler);

    await expect(manager.reapDeadAgentProcesses()).resolves.toBe(0);

    expect(handler).toHaveBeenCalledTimes(1);
  });

  test('startLivenessSweep is idempotent and runs one sweep per interval', async () => {
    vi.useFakeTimers();
    const reap = vi.spyOn(manager, 'reapDeadAgentProcesses').mockResolvedValue(0);

    manager.startLivenessSweep();
    manager.startLivenessSweep();
    vi.advanceTimersByTime(AGENT_LIVENESS_SWEEP_INTERVAL_MS - 1);
    expect(reap).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);

    expect(reap).toHaveBeenCalledTimes(1);
  });

  test('stopLivenessSweep clears the timer and is idempotent', async () => {
    vi.useFakeTimers();
    const reap = vi.spyOn(manager, 'reapDeadAgentProcesses').mockResolvedValue(0);
    manager.startLivenessSweep();

    manager.stopLivenessSweep();
    manager.stopLivenessSweep();
    vi.advanceTimersByTime(AGENT_LIVENESS_SWEEP_INTERVAL_MS * 3);

    expect(reap).not.toHaveBeenCalled();
  });

  test('the sweep timer is unref-ed so it never keeps the daemon alive', async () => {
    const unref = vi.fn();
    const setIntervalSpy = vi
      .spyOn(globalThis, 'setInterval')
      .mockImplementation(() => ({ unref }) as unknown as ReturnType<typeof setInterval>);
    try {
      manager.startLivenessSweep();
      expect(unref).toHaveBeenCalledTimes(1);
    } finally {
      setIntervalSpy.mockRestore();
    }
  });
});

describe('stopping slots in the liveness sweep', () => {
  let deps: AgentProcessManagerDeps;
  let manager: AgentProcessManager;
  let nowMs: number;
  const releaseHungStops: (() => Promise<void>)[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    releaseHungStops.length = 0;
    deps = createDeps();
    nowMs = 1_000_000;
    // The manager holds the same clock object, so this controls stoppingSince and the timeout.
    deps.clock.now = () => nowMs;
    manager = new AgentProcessManager(deps);
  });

  afterEach(async () => {
    // Release each stop a test left hanging, so its bounded-stop timer is cleared.
    for (const release of releaseHungStops.splice(0)) {
      await release();
    }
  });

  function serviceStop(): ReturnType<typeof vi.fn> {
    return deps.agentServices.get('opencode-sdk')!.stop as ReturnType<typeof vi.fn>;
  }

  function serviceSpawn(): ReturnType<typeof vi.fn> {
    return deps.agentServices.get('opencode-sdk')!.spawn as ReturnType<typeof vi.fn>;
  }

  function markDead(pid: number): void {
    (deps.processes.kill as unknown as { markDead: (pid: number) => void }).markDead(pid);
  }

  /** Exited lifecycle facts enqueued since the last clear. */
  function exitedFacts(): Record<string, unknown>[] {
    return vi
      .mocked(deps.lifecycleOutbox.enqueue)
      .mock.calls.map(([fact]) => fact as unknown as Record<string, unknown>)
      .filter((fact) => fact.kind === 'exited');
  }

  /** A promise the test resolves by hand. */
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  }

  /** Starts the agent, then starts a stop whose harness call never resolves. The slot is stopping. */
  async function startHungStop() {
    await manager.ensureRunning(createOpts());
    const hung = deferred<undefined>();
    serviceStop().mockImplementationOnce(() => hung.promise);
    const stopping = manager.stop({
      chatroomId: CHATROOM_ID,
      role: ROLE,
      reason: 'user.stop',
      workingDir: '/tmp/test',
    });
    await vi.waitFor(() => expect(manager.getSlot(CHATROOM_ID, ROLE)?.state).toBe('stopping'));
    vi.mocked(deps.lifecycleOutbox.enqueue).mockClear();
    releaseHungStops.push(async () => {
      hung.resolve(undefined);
      await stopping;
    });
    return { hung, stopping };
  }

  test('a dead pid past the timeout is cleared: one exited fact, idle slot, presence notified', async () => {
    await startHungStop();
    const handler = vi.fn();
    manager.subscribeAgentPresenceChanged(handler);
    markDead(PID);
    nowMs += STOPPING_TIMEOUT_MS;

    await expect(manager.reapDeadAgentProcesses()).resolves.toBe(1);

    expect(manager.getSlot(CHATROOM_ID, ROLE)?.state).toBe('idle');
    expect(manager.getSlot(CHATROOM_ID, ROLE)?.pid).toBeUndefined();
    expect(manager.listWorkspacePresences()).toEqual([]);
    expect(exitedFacts()).toEqual([
      expect.objectContaining({ kind: 'exited', pid: PID, stopReason: 'daemon.stop_timeout' }),
    ]);
    expect(handler).toHaveBeenCalled();
  });

  test('a hung stop that resolves after the sweep enqueues nothing more and resolves success', async () => {
    const { hung, stopping } = await startHungStop();
    markDead(PID);
    nowMs += STOPPING_TIMEOUT_MS;
    await manager.reapDeadAgentProcesses();

    hung.resolve(undefined);

    await expect(stopping).resolves.toEqual({ success: true });
    expect(exitedFacts()).toHaveLength(1);
    expect(manager.getSlot(CHATROOM_ID, ROLE)?.state).toBe('idle');
  });

  test('a hung stop that resolves after a new run started does not touch the new run', async () => {
    const { hung, stopping } = await startHungStop();
    markDead(PID);
    nowMs += STOPPING_TIMEOUT_MS;
    await manager.reapDeadAgentProcesses();

    // A new run starts with a different pid. The old stop must leave it alone.
    serviceSpawn().mockImplementationOnce(async () => ({
      pid: PID + 1,
      onExit: vi.fn(),
      onOutput: vi.fn(),
      onAgentEnd: vi.fn(),
    }));
    await manager.ensureRunning(createOpts());
    vi.mocked(deps.persistence.clearAgentPid).mockClear();
    vi.mocked(deps.lifecycleOutbox.enqueue).mockClear();

    hung.resolve(undefined);
    await stopping;

    expect(manager.getSlot(CHATROOM_ID, ROLE)).toMatchObject({ state: 'running', pid: PID + 1 });
    expect(exitedFacts()).toEqual([]);
    expect(deps.persistence.clearAgentPid).not.toHaveBeenCalled();
  });

  test('a dead pid under the timeout is untouched: no fact, no kill, state stopping', async () => {
    const { hung, stopping } = await startHungStop();
    markDead(PID);
    nowMs += STOPPING_TIMEOUT_MS - 1;

    await expect(manager.reapDeadAgentProcesses()).resolves.toBe(0);

    expect(manager.getSlot(CHATROOM_ID, ROLE)?.state).toBe('stopping');
    expect(exitedFacts()).toEqual([]);
    expect(deps.processes.kill).not.toHaveBeenCalledWith(-PID, 'SIGKILL');
    hung.resolve(undefined);
    await stopping;
  });

  test('a live pid past the timeout is untouched: no fact, no kill, state stopping', async () => {
    const { hung, stopping } = await startHungStop();
    nowMs += STOPPING_TIMEOUT_MS * 2;

    await expect(manager.reapDeadAgentProcesses()).resolves.toBe(0);

    expect(manager.getSlot(CHATROOM_ID, ROLE)?.state).toBe('stopping');
    expect(exitedFacts()).toEqual([]);
    expect(deps.processes.kill).not.toHaveBeenCalledWith(-PID, 'SIGKILL');
    // Mark the process dead before the stop resolves, so the stop's own confirmation returns.
    markDead(PID);
    hung.resolve(undefined);
    await stopping;
  });

  test('a stop that completes emits exactly one exited fact, and a later sweep does nothing', async () => {
    await manager.ensureRunning(createOpts());
    serviceStop().mockImplementationOnce(async (pid: number) => {
      markDead(pid);
    });

    await expect(
      manager.stop({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        reason: 'user.stop',
        workingDir: '/tmp/test',
      })
    ).resolves.toEqual({ success: true });
    expect(exitedFacts()).toHaveLength(1);
    expect(manager.getSlot(CHATROOM_ID, ROLE)?.state).toBe('idle');

    nowMs += STOPPING_TIMEOUT_MS;
    await expect(manager.reapDeadAgentProcesses()).resolves.toBe(0);
    expect(exitedFacts()).toHaveLength(1);
  });

  test('a second sweep after the clear resolves 0 and enqueues nothing more', async () => {
    await startHungStop();
    markDead(PID);
    nowMs += STOPPING_TIMEOUT_MS;
    await expect(manager.reapDeadAgentProcesses()).resolves.toBe(1);

    await expect(manager.reapDeadAgentProcesses()).resolves.toBe(0);

    expect(exitedFacts()).toHaveLength(1);
  });
});

describe('prompt capture', () => {
  test('attaches no sink and writes nothing without the backend hint', async () => {
    const deps = createDeps();
    const manager = new AgentProcessManager(deps);

    await manager.ensureRunning(createOpts());

    const spawnOptions = (deps.agentServices.get('opencode-sdk')!.spawn as ReturnType<typeof vi.fn>)
      .mock.calls[0][0] as SpawnOptions;
    expect(spawnOptions.onSystemPromptObserved).toBeUndefined();
    expect(promptRecordMutations(deps, 'writeSystemPrompt')).toHaveLength(0);
  });

  test('captures the system prompt the adapter proved it applied', async () => {
    const { deps } = await setupSystemCapture();

    const calls = promptRecordMutations(deps, 'writeSystemPrompt');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      sessionId: 'test-session',
      chatroomId: CHATROOM_ID,
      role: ROLE,
      observedAt: 111,
      harness: 'cursor-sdk',
      body: { kind: 'dedicated_system', text: 'You are a builder' },
    });
    expect(calls[0].systemKey).toMatch(/^[0-9a-f-]{36}$/);
  });

  test('takes provenance from what the adapter reported, not the init result', async () => {
    const { deps } = await setupSystemCapture({ systemPrompt: 'OVERRIDE' });

    const calls = promptRecordMutations(deps, 'writeSystemPrompt');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      body: { kind: 'dedicated_system', text: 'OVERRIDE' },
    });
  });

  test('stores an explicit no-system observation as evidence', async () => {
    const { service } = createNativeSdkService('cursor-sdk');
    service.spawn.mockImplementation(async (options: SpawnOptions) => {
      options.onSystemPromptObserved?.({
        observedAt: 222,
        body: { kind: 'none' },
      });
      return {
        pid: PID,
        harnessSessionId: 'sess-cursor-1',
        onExit: vi.fn(),
        onOutput: vi.fn(),
      } satisfies SpawnResult;
    });
    const deps = depsWithCapture();
    deps.agentServices = new Map([['cursor-sdk', service]]);
    const manager = new AgentProcessManager(deps);

    await manager.ensureRunning(createOpts({ agentHarness: 'cursor-sdk' }));

    const calls = promptRecordMutations(deps, 'writeSystemPrompt');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ observedAt: 222, body: { kind: 'none' } });
  });

  test('freezes the system key and harness into the delivery closure', async () => {
    const { deps, manager, service } = await setupSystemCapture();
    const systemKey = promptRecordMutations(deps, 'writeSystemPrompt')[0].systemKey;
    const onAcceptedDelivery = vi.fn();

    await manager.resumeTurnForSlot({
      chatroomId: CHATROOM_ID,
      role: ROLE,
      prompt: 'P',
      onAcceptedDelivery,
    });

    const adapterCallback = service.resumeTurn.mock.calls[0][2];
    expect(adapterCallback).toBeTypeOf('function');
    adapterCallback!({ text: 'DELIVERED', observedAt: 333 });

    expect(onAcceptedDelivery).toHaveBeenCalledWith({
      text: 'DELIVERED',
      observedAt: 333,
      systemKey,
      harness: 'cursor-sdk',
    });
  });

  test('passes no delivery observer on non-task resumes', async () => {
    const { manager, service } = await setupSystemCapture();

    await manager.resumeTurnForSlot({
      chatroomId: CHATROOM_ID,
      role: ROLE,
      prompt: 'NUDGE',
    });

    expect(service.resumeTurn.mock.calls[0][2]).toBeUndefined();
  });

  test('a replacement launch does not inherit the previous key', async () => {
    const liveness = createLivenessAwareProcessKill();
    const { service } = createNativeSdkService('cursor-sdk');
    let spawnCount = 0;
    service.spawn.mockImplementation(async (options: SpawnOptions) => {
      spawnCount += 1;
      liveness.markAlive(PID);
      if (spawnCount === 1) {
        options.onSystemPromptObserved?.({
          observedAt: 111,
          body: { kind: 'dedicated_system', text: options.systemPrompt },
        });
      }
      return {
        pid: PID,
        harnessSessionId: `sess-cursor-${spawnCount}`,
        onExit: vi.fn(),
        onOutput: vi.fn(),
      } satisfies SpawnResult;
    });
    service.stop.mockImplementation(async (pid: number) => {
      liveness.markDead(pid);
    });
    const deps = depsWithCapture();
    deps.agentServices = new Map([['cursor-sdk', service]]);
    deps.processes = { kill: liveness.kill };
    const manager = new AgentProcessManager(deps);

    await manager.ensureRunning(createOpts({ agentHarness: 'cursor-sdk' }));
    const firstKey = promptRecordMutations(deps, 'writeSystemPrompt')[0].systemKey;
    expect(firstKey).toBeDefined();

    await manager.stop({ chatroomId: CHATROOM_ID, role: ROLE, reason: 'user.stop' });
    await manager.ensureRunning(createOpts({ agentHarness: 'cursor-sdk' }));

    const onAcceptedDelivery = vi.fn();
    await manager.resumeTurnForSlot({
      chatroomId: CHATROOM_ID,
      role: ROLE,
      prompt: 'P',
      onAcceptedDelivery,
    });
    service.resumeTurn.mock.calls.at(-1)![2]!({ text: 'DELIVERED', observedAt: 444 });

    expect(onAcceptedDelivery).toHaveBeenCalledWith({
      text: 'DELIVERED',
      observedAt: 444,
      harness: 'cursor-sdk',
    });
  });

  test('a failing capture never changes spawn or resume', async () => {
    const { service } = createNativeSdkService('cursor-sdk');
    service.spawn.mockImplementation(async (options: SpawnOptions) => {
      options.onSystemPromptObserved?.({
        observedAt: 111,
        body: { kind: 'dedicated_system', text: options.systemPrompt },
      });
      return {
        pid: PID,
        harnessSessionId: 'sess-cursor-1',
        onExit: vi.fn(),
        onOutput: vi.fn(),
      } satisfies SpawnResult;
    });
    const deps = depsWithCapture();
    deps.agentServices = new Map([['cursor-sdk', service]]);
    (deps.backend.mutation as ReturnType<typeof vi.fn>).mockImplementation((fn: unknown) =>
      getFunctionName(fn as never).startsWith('promptRecords:')
        ? Promise.reject(new Error('denied'))
        : Promise.resolve({ allowed: true, binding: LAUNCH_BINDING })
    );
    const manager = new AgentProcessManager(deps);

    await expect(
      manager.ensureRunning(createOpts({ agentHarness: 'cursor-sdk' }))
    ).resolves.toMatchObject({ success: true, pid: PID });

    const onAcceptedDelivery = vi.fn();
    await expect(
      manager.resumeTurnForSlot({
        chatroomId: CHATROOM_ID,
        role: ROLE,
        prompt: 'P',
        onAcceptedDelivery,
      })
    ).resolves.toBeUndefined();

    expect(service.spawn).toHaveBeenCalledOnce();
    expect(service.resumeTurn).toHaveBeenCalledOnce();
    service.resumeTurn.mock.calls[0][2]!({ text: 'DELIVERED', observedAt: 555 });
    expect(onAcceptedDelivery).toHaveBeenCalledOnce();
  });

  test('keeps prompt text out of the slot projection', async () => {
    const { manager } = await setupSystemCapture();

    const slot = manager.getSlot(CHATROOM_ID, ROLE);
    expect(JSON.stringify(slot)).not.toContain('You are a builder');
    expect(slot).toEqual(
      expect.objectContaining({
        state: 'running',
        pid: PID,
        harness: 'cursor-sdk',
      })
    );
    expect(Object.keys(slot!)).not.toContain('launchObservations');
    expect(Object.keys(slot!)).not.toContain('systemKey');
  });
});
