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

import { Deferred, Effect, Layer } from 'effect';
import { describe, expect, it, vi } from 'vitest';

import { daemonSessionToLayers } from './daemon-layers.js';
import {
  DaemonAgentProcessManagerCommandService,
  DaemonAgentProcessManagerService,
  DaemonAgentProcessManagerServiceLive,
  DaemonMachineService,
  DaemonMachineServiceLive,
  DaemonMutableStateService,
  DaemonSessionService,
  DaemonSpawningService,
  DaemonSpawningServiceLive,
} from './daemon-services.js';
import type { ConvexClient } from './daemon-types.js';
import { createFakeWorkspaceService, createMockDaemonSessionInit } from './testing/index.js';
import { createMockDaemonDeps } from './testing/mock-daemon-deps.js';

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
      events: {} as any,
      workspaceService: createFakeWorkspaceService(),
      lastPushedModels: null,
      lastPushedHarnessFingerprint: null,
      logEvent: async () => undefined,
      taskService: {} as never,
      agentConfigRegistry: { get: () => undefined } as never,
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
      events: {} as any,
      workspaceService: createFakeWorkspaceService(),
      lastPushedModels: null,
      lastPushedHarnessFingerprint: null,
      logEvent: async () => undefined,
      taskService: {} as never,
      agentConfigRegistry: { get: () => undefined } as never,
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
      events: {} as any,
      workspaceService,
      lastPushedModels: null,
      lastPushedHarnessFingerprint: null,
      logEvent: async () => undefined,
      taskService: {} as never,
      agentConfigRegistry: { get: () => undefined } as never,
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
// F. DaemonMutableStateService — Codex discovery/publication lock
// ---------------------------------------------------------------------------

/** Reject after `ms` so a shared-lock mistake fails instead of hanging the suite. */
function withDeadline<T>(promise: Promise<T>, ms = 2_000): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms)
    ),
  ]);
}

describe('DaemonMutableStateService — codexModelsDiscoveryLock', () => {
  it('serializes critical sections across separately run effects on shared layers', async () => {
    const layers = daemonSessionToLayers(createMockDaemonSessionInit());
    const gate = await Effect.runPromise(Deferred.make<void>());
    let inFlight = 0;
    let maxInFlight = 0;
    let markEntered: () => void = () => {};
    const entered = new Promise<void>((resolve) => {
      markEntered = resolve;
    });

    const critical = Effect.gen(function* () {
      const mutable = yield* DaemonMutableStateService;
      yield* mutable.codexModelsDiscoveryLock.withPermits(1)(
        Effect.gen(function* () {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          markEntered();
          yield* Deferred.await(gate);
          inFlight -= 1;
        })
      );
    });

    const first = Effect.runPromise(critical.pipe(Effect.provide(layers)));
    await entered;
    const second = Effect.runPromise(critical.pipe(Effect.provide(layers)));
    // Let the second effect reach the lock and block there.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(maxInFlight).toBe(1);
    expect(inFlight).toBe(1);

    await Effect.runPromise(Deferred.succeed(gate, undefined));
    await Promise.all([first, second]);
    expect(maxInFlight).toBe(1);
  });

  it('is a distinct lock from modelsPushLock', async () => {
    const layers = daemonSessionToLayers(createMockDaemonSessionInit());
    const distinct = await Effect.runPromise(
      Effect.gen(function* () {
        const mutable = yield* DaemonMutableStateService;
        return mutable.codexModelsDiscoveryLock !== mutable.modelsPushLock;
      }).pipe(Effect.provide(layers))
    );
    expect(distinct).toBe(true);
  });

  it('gives independently constructed layers independent locks', async () => {
    const layersA = daemonSessionToLayers(createMockDaemonSessionInit());
    const layersB = daemonSessionToLayers(createMockDaemonSessionInit());
    const gate = await Effect.runPromise(Deferred.make<void>());
    let markHeld: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      markHeld = resolve;
    });

    const hold = Effect.gen(function* () {
      const mutable = yield* DaemonMutableStateService;
      yield* mutable.codexModelsDiscoveryLock.withPermits(1)(
        Effect.gen(function* () {
          markHeld();
          yield* Deferred.await(gate);
        })
      );
    });
    const acquire = Effect.gen(function* () {
      const mutable = yield* DaemonMutableStateService;
      yield* mutable.codexModelsDiscoveryLock.withPermits(1)(Effect.void);
    });

    const heldRun = Effect.runPromise(hold.pipe(Effect.provide(layersA)));
    await held;
    // The other layer's lock is free even while A holds its own.
    await withDeadline(Effect.runPromise(acquire.pipe(Effect.provide(layersB))));
    await Effect.runPromise(Deferred.succeed(gate, undefined));
    await heldRun;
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
});
