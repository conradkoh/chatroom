// fallow-ignore-file unused-file
/**
 * Mock DaemonSessionInit factory for unit tests.
 *
 * Usage:
 *   const init = createMockDaemonSessionInit();
 *   const init = createMockDaemonSessionInit({ sessionId: 'my-session' });
 */

import { vi } from 'vitest';

import { createMockDaemonDeps } from './mock-daemon-deps.js';
import { createInMemoryTaskStateRepository } from '../../infrastructure/inbox/task-state-repository.js';
import {
  createAgentProcessService,
  createInMemoryTaskDeliverySnapshotStore,
} from '../../services/service-interfaces.js';
import type { WorkspaceService } from '../../services/workspace-service/index.js';
import type { DaemonSessionInit, ConvexClient } from '../daemon-types.js';

/** A WorkspaceService whose methods are spies. Every directory is registered by default. */
export function createFakeWorkspaceService(
  overrides?: Partial<WorkspaceService>
): WorkspaceService {
  return {
    fileTree: {
      ensure: vi.fn(async () => {
        throw new Error('fileTree.ensure is not stubbed');
      }),
      stop: vi.fn(async () => {}),
      disable: vi.fn(async () => {}),
      oneShot: vi.fn(async () => {}),
      stopAll: vi.fn(async () => {}),
    },
    start: vi.fn(),
    refresh: vi.fn(async () => {}),
    isRegistered: vi.fn(() => true),
    stopAll: vi.fn(async () => {}),
    ...overrides,
  };
}

/**
 * Creates a minimal DaemonSessionInit for unit tests (flat deps shape).
 */
export function createMockDaemonSessionInit(
  overrides?: Partial<DaemonSessionInit>
): DaemonSessionInit {
  const deps = createMockDaemonDeps();
  const init = {
    client: {} as ConvexClient,
    sessionId: 'test-session-id',
    machineId: 'test-machine-id',
    convexUrl: 'http://test:3210',
    config: null,
    backend: deps.backend,
    fs: deps.fs,
    machine: deps.machine,
    spawning: deps.spawning,
    agentProcessManager: deps.agentProcessManager,
    agentProcessManagerService: undefined,
    snapshots: createInMemoryTaskDeliverySnapshotStore(),
    taskStateRepository: createInMemoryTaskStateRepository(),
    agentLifecycleOutbox: {
      enqueue: async () => ({ success: true }),
      get: () => ({ enqueue: async () => ({ success: true }), flushNow: async () => undefined }),
      stop: async () => undefined,
      stopAll: async () => undefined,
    } as never,
    agentServices: new Map(),
    machineActionStream: {
      start: vi.fn(async () => undefined),
      stop: vi.fn(),
      appliedSeq: vi.fn(() => 0),
    },
    machineActionStreamFeed: { subscribe: vi.fn(() => () => undefined) },
    workspaceService: createFakeWorkspaceService(),
    workspaceMembershipFeed: { subscribe: vi.fn(() => () => undefined) },
    workspaceStateOutbox: {
      enqueueAndWait: async () => ({ applied: true }),
      enqueue: async () => undefined,
      flushNow: async () => undefined,
      stop: async () => undefined,
      stopAll: async () => undefined,
    } as never,
    lastPushedModels: null,
    lastPushedHarnessFingerprint: null,
    logEvent: async () => undefined,
    ...overrides,
  };
  return {
    ...init,
    agentProcessManagerService:
      overrides?.agentProcessManagerService ??
      createAgentProcessService({ execution: init.agentProcessManager }),
  } as DaemonSessionInit;
}
