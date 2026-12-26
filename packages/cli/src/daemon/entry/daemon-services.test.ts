/**
 * Daemon Services Tests (Phase E1)
 *
 * Tests for the four new daemon-specific Effect services and the
 * daemonSessionToLayers() convenience builder:
 *
 *   - DaemonMachineService
 *   - DaemonSpawningService
 *   - DaemonAgentProcessManagerService
 *   - DaemonSessionService
 *   - daemonSessionToLayers()
 */

import { Effect, Layer } from 'effect';
import { describe, expect, it, vi } from 'vitest';

import { daemonSessionToLayers } from './daemon-layers.js';
import {
  DaemonAgentProcessManagerCommandService,
  DaemonAgentProcessManagerService,
  DaemonAgentProcessManagerServiceLive,
  DaemonMachineService,
  DaemonMachineServiceLive,
  DaemonSessionService,
  DaemonSpawningService,
  DaemonSpawningServiceLive,
} from './daemon-services.js';
import type { ConvexClient } from './daemon-types.js';
import { createFakeWorkspaceService, createMockDaemonSessionInit } from './testing/index.js';
import { createMockDaemonDeps } from './testing/mock-daemon-deps.js';
import { createInMemoryTaskStateRepository } from '../infrastructure/inbox/task-state-repository.js';

// ---------------------------------------------------------------------------
// A. DaemonMachineService
// ---------------------------------------------------------------------------

describe('DaemonMachineService', () => {
  it('listAgentEntries delegates to underlying MachineStateOps', async () => {
    const expectedEntries = [
      { chatroomId: 'room-1', role: 'builder', entry: { pid: 1234, harness: 'pi-sdk' as any } },
    ];
    const ops = {
      clearAgentPid: vi.fn().mockResolvedValue(undefined),
      clearChatroomAgentPids: vi.fn().mockResolvedValue(undefined),
      persistAgentPid: vi.fn().mockResolvedValue(undefined),
      listAgentEntries: vi.fn().mockResolvedValue(expectedEntries),
      persistEventCursor: vi.fn().mockResolvedValue(undefined),
      loadEventCursor: vi.fn().mockResolvedValue(null),
    };

    const layer = DaemonMachineServiceLive(ops);
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* DaemonMachineService;
        return yield* svc.listAgentEntries('machine-e1');
      }).pipe(Effect.provide(layer))
    );

    expect(result).toEqual(expectedEntries);
    expect(ops.listAgentEntries).toHaveBeenCalledWith('machine-e1');
  });

  it('clearAgentPid delegates to underlying MachineStateOps', async () => {
    const ops = {
      clearAgentPid: vi.fn().mockResolvedValue(undefined),
      clearChatroomAgentPids: vi.fn().mockResolvedValue(undefined),
      persistAgentPid: vi.fn().mockResolvedValue(undefined),
      listAgentEntries: vi.fn().mockResolvedValue([]),
      persistEventCursor: vi.fn().mockResolvedValue(undefined),
      loadEventCursor: vi.fn().mockResolvedValue(null),
    };

    const layer = DaemonMachineServiceLive(ops);
    await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* DaemonMachineService;
        yield* svc.clearAgentPid('m-1', 'room-2', 'planner');
      }).pipe(Effect.provide(layer))
    );

    expect(ops.clearAgentPid).toHaveBeenCalledWith('m-1', 'room-2', 'planner');
  });

  it('loadEventCursor returns null when no cursor is persisted', async () => {
    const ops = {
      clearAgentPid: vi.fn().mockResolvedValue(undefined),
      clearChatroomAgentPids: vi.fn().mockResolvedValue(undefined),
      persistAgentPid: vi.fn().mockResolvedValue(undefined),
      listAgentEntries: vi.fn().mockResolvedValue([]),
      persistEventCursor: vi.fn().mockResolvedValue(undefined),
      loadEventCursor: vi.fn().mockResolvedValue(null),
    };

    const layer = DaemonMachineServiceLive(ops);
    const cursor = await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* DaemonMachineService;
        return yield* svc.loadEventCursor('machine-e1-cursor');
      }).pipe(Effect.provide(layer))
    );

    expect(cursor).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// B. DaemonSpawningService
// ---------------------------------------------------------------------------

describe('DaemonSpawningService', () => {
  it('shouldAllowSpawn delegates to underlying SpawningOps and returns allowed=true', () => {
    const ops = {
      shouldAllowSpawn: vi.fn().mockReturnValue({ allowed: true }),
      wouldAllowSpawn: vi.fn().mockReturnValue({ allowed: true }),
    };

    const layer = DaemonSpawningServiceLive(ops);
    const result = Effect.runSync(
      Effect.gen(function* () {
        const svc = yield* DaemonSpawningService;
        return svc.shouldAllowSpawn('room-spawn', 'user.start');
      }).pipe(Effect.provide(layer))
    );

    expect(result).toEqual({ allowed: true });
    expect(ops.shouldAllowSpawn).toHaveBeenCalledWith('room-spawn', 'user.start');
  });
});

// ---------------------------------------------------------------------------
// C. DaemonAgentProcessManagerService
// ---------------------------------------------------------------------------

describe('DaemonAgentProcessManagerService', () => {
  it('getSlot returns undefined for unknown agent', () => {
    const mockMgr = {
      ensureRunning: vi.fn(),
      stop: vi.fn(),
      handleExit: vi.fn(),
      getSlot: vi.fn().mockReturnValue(undefined),
      listActive: vi.fn().mockReturnValue([]),
      clearStuckStoppingSlot: vi.fn().mockResolvedValue(false),
    } as any;

    const layer = DaemonAgentProcessManagerServiceLive(mockMgr, {
      runSerializedForAgent: vi.fn(async (_key, _options, operation) =>
        operation({} as never, { signal: new AbortController().signal })
      ),
    } as never);
    const slot = Effect.runSync(
      Effect.gen(function* () {
        const svc = yield* DaemonAgentProcessManagerService;
        return svc.getSlot('room-unknown', 'builder');
      }).pipe(Effect.provide(layer))
    );

    expect(slot).toBeUndefined();
    expect(mockMgr.getSlot).toHaveBeenCalledWith('room-unknown', 'builder');
  });
});

// ---------------------------------------------------------------------------
// D. DaemonSessionService
// ---------------------------------------------------------------------------

describe('DaemonSessionService', () => {
  it('yields sessionId and machineId from the provided service shape', () => {
    const layer = Layer.succeed(DaemonSessionService, {
      sessionId: 'sess-e1',
      machineId: 'machine-e1',
      convexUrl: 'http://test:3210',
      client: {} as ConvexClient,
      config: null,
      backend: { mutation: vi.fn(), query: vi.fn() } as any,
      fs: { stat: vi.fn() } as any,
      agentServices: new Map(),
      workspaceService: createFakeWorkspaceService(),
      lastPushedModels: null,
      lastPushedHarnessFingerprint: null,
      logEvent: async () => undefined,
      taskService: {} as never,
      taskStateRepository: {} as never,
      agentConfigRegistry: { get: () => undefined } as never,
      machineActionStream: { start: vi.fn(), stop: vi.fn(), appliedSeq: () => 0 } as never,
      commandStreamHandlerSlot: { set: vi.fn(), clear: vi.fn(), dispatch: vi.fn() } as never,
    });

    const { sessionId, machineId } = Effect.runSync(
      Effect.gen(function* () {
        const svc = yield* DaemonSessionService;
        return { sessionId: svc.sessionId, machineId: svc.machineId };
      }).pipe(Effect.provide(layer))
    );

    expect(sessionId).toBe('sess-e1');
    expect(machineId).toBe('machine-e1');
  });

  it('exposes flat backend and fs deps (no ctx.deps indirection)', () => {
    const backendMock = { mutation: vi.fn(), query: vi.fn() } as any;
    const fsMock = { stat: vi.fn() } as any;

    const layer = Layer.succeed(DaemonSessionService, {
      sessionId: 'sess-e3',
      machineId: 'machine-e3',
      convexUrl: 'http://test:3210',
      client: {} as ConvexClient,
      config: null,
      backend: backendMock,
      fs: fsMock,
      agentServices: new Map(),
      workspaceService: createFakeWorkspaceService(),
      lastPushedModels: null,
      lastPushedHarnessFingerprint: null,
      logEvent: async () => undefined,
      taskService: {} as never,
      taskStateRepository: {} as never,
      agentConfigRegistry: { get: () => undefined } as never,
      machineActionStream: { start: vi.fn(), stop: vi.fn(), appliedSeq: () => 0 } as never,
      commandStreamHandlerSlot: { set: vi.fn(), clear: vi.fn(), dispatch: vi.fn() } as never,
    });

    const { backend, fs } = Effect.runSync(
      Effect.gen(function* () {
        const svc = yield* DaemonSessionService;
        return { backend: svc.backend, fs: svc.fs };
      }).pipe(Effect.provide(layer))
    );

    expect(backend).toBe(backendMock);
    expect(fs).toBe(fsMock);
  });

  it('exposes the workspace service it was given', () => {
    const workspaceService = createFakeWorkspaceService();

    const layer = Layer.succeed(DaemonSessionService, {
      sessionId: 'sess-e3b',
      machineId: 'machine-e3b',
      convexUrl: 'http://test:3210',
      client: {} as ConvexClient,
      config: null,
      backend: { mutation: vi.fn(), query: vi.fn() } as any,
      fs: { stat: vi.fn() } as any,
      agentServices: new Map(),
      workspaceService,
      lastPushedModels: null,
      lastPushedHarnessFingerprint: null,
      logEvent: async () => undefined,
      taskService: {} as never,
      taskStateRepository: {} as never,
      agentConfigRegistry: { get: () => undefined } as never,
      machineActionStream: { start: vi.fn(), stop: vi.fn(), appliedSeq: () => 0 } as never,
      commandStreamHandlerSlot: { set: vi.fn(), clear: vi.fn(), dispatch: vi.fn() } as never,
    });

    const result = Effect.runSync(
      Effect.gen(function* () {
        const svc = yield* DaemonSessionService;
        return svc.workspaceService;
      }).pipe(Effect.provide(layer))
    );

    expect(result).toBe(workspaceService);
  });
});

// ---------------------------------------------------------------------------
// E. daemonSessionToLayers()
// ---------------------------------------------------------------------------

describe('daemonSessionToLayers', () => {
  it('exposes the queue-backed agent process manager service', async () => {
    const deps = createMockDaemonDeps();
    const init = createMockDaemonSessionInit({
      backend: deps.backend,
      fs: deps.fs,
      machine: deps.machine,
      spawning: deps.spawning,
      agentProcessManager: deps.agentProcessManager,
    });

    const service = await Effect.runPromise(
      Effect.gen(function* () {
        return yield* DaemonAgentProcessManagerCommandService;
      }).pipe(Effect.provide(daemonSessionToLayers(init)))
    );

    expect(service).toBe(init.agentProcessManagerService);
  });

  it('builds a layer that provides DaemonSessionService with init identity fields', async () => {
    const deps = createMockDaemonDeps();
    const init = createMockDaemonSessionInit({
      backend: deps.backend,
      fs: deps.fs,
      machine: deps.machine,
      spawning: deps.spawning,
      agentProcessManager: deps.agentProcessManager,
      sessionId: 'sess-from-init',
      machineId: 'machine-from-init',
    });

    const layer = daemonSessionToLayers(init);
    const { sessionId, machineId } = await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* DaemonSessionService;
        return { sessionId: svc.sessionId, machineId: svc.machineId };
      }).pipe(Effect.provide(layer))
    );

    expect(sessionId).toBe('sess-from-init');
    expect(machineId).toBe('machine-from-init');
  });

  it('populates flat backend/fs from init (E3 extension)', async () => {
    const deps = createMockDaemonDeps();
    const init = createMockDaemonSessionInit({
      backend: deps.backend,
      fs: deps.fs,
      machine: deps.machine,
      spawning: deps.spawning,
      agentProcessManager: deps.agentProcessManager,
    });

    const layer = daemonSessionToLayers(init);
    const { backend, fs } = await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* DaemonSessionService;
        return { backend: svc.backend, fs: svc.fs };
      }).pipe(Effect.provide(layer))
    );

    expect(backend).toBe(deps.backend);
    expect(fs).toBe(deps.fs);
  });

  it('passes the init workspace service through by reference', async () => {
    const deps = createMockDaemonDeps();
    const workspaceService = createFakeWorkspaceService();
    const init = createMockDaemonSessionInit({
      backend: deps.backend,
      fs: deps.fs,
      machine: deps.machine,
      spawning: deps.spawning,
      agentProcessManager: deps.agentProcessManager,
      workspaceService,
    });

    const layer = daemonSessionToLayers(init);
    const service = await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* DaemonSessionService;
        return svc.workspaceService;
      }).pipe(Effect.provide(layer))
    );

    expect(service).toBe(workspaceService);
  });

  it('passes the init task state repository through by reference', async () => {
    const deps = createMockDaemonDeps();
    const taskStateRepository = createInMemoryTaskStateRepository();
    const init = createMockDaemonSessionInit({
      backend: deps.backend,
      fs: deps.fs,
      machine: deps.machine,
      spawning: deps.spawning,
      agentProcessManager: deps.agentProcessManager,
      taskStateRepository,
    });

    const layer = daemonSessionToLayers(init);
    const service = await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* DaemonSessionService;
        return svc.taskStateRepository;
      }).pipe(Effect.provide(layer))
    );

    expect(service).toBe(taskStateRepository);
  });
});
