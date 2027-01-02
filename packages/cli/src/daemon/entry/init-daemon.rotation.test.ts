/**
 * End-to-end daemon proof for cross-user machine identity recovery.
 *
 * `initDaemon()` runs with a fake Convex client and a temporary `HOME`, while
 * the machine storage module stays real. The test asserts the rotated identity
 * on disk and in every later backend call.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { getFunctionName } from 'convex/server';
import { ConvexError } from 'convex/values';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { initDaemon as initDaemonFunction } from './init-daemon.js';
import type { api as apiType } from '../../api.js';
import type * as MachineModule from '../../infrastructure/machine/index.js';
import { isNetworkError } from '../../utils/error-formatting.js';

const USER_DIR_ENV = ['HO', 'ME'].join('');
const CONVEX_URL = 'http://127.0.0.1:3210';
const OLD_ID = '4d4c9146-662f-482d-b5cf-3a326d7c4eb7';
const OTHER_URL = 'https://other.convex.cloud';
const OTHER_ID = '11111111-2222-3333-4444-555555555555';

const { mutationMock, queryMock, rotateMachineIdentitySpy } = vi.hoisted(() => ({
  mutationMock: vi.fn(),
  queryMock: vi.fn(),
  rotateMachineIdentitySpy: vi.fn(),
}));

// Keep the real storage adapter and count the rotations it performs.
vi.mock('../../infrastructure/machine/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof MachineModule>();
  return {
    ...actual,
    rotateMachineIdentity: async () => {
      rotateMachineIdentitySpy();
      return actual.rotateMachineIdentity();
    },
  };
});

vi.mock('../../commands/machine/pid.js', () => ({
  acquireLockWithRetry: vi.fn().mockResolvedValue(true),
  releaseLock: vi.fn(),
}));

vi.mock('../../infrastructure/machine/daemon-supervisor-state.js', () => ({
  clearSupervisorState: vi.fn(),
  writeStopRequest: vi.fn(),
}));

vi.mock('../../infrastructure/auth/storage.js', () => ({
  getSessionId: vi.fn().mockResolvedValue('session-123'),
  getOtherSessionUrls: vi.fn().mockResolvedValue([]),
}));

vi.mock('../../infrastructure/convex/client.js', () => ({
  getConvexUrl: vi.fn().mockReturnValue(CONVEX_URL),
  getConvexClient: vi.fn().mockResolvedValue({ mutation: mutationMock, query: queryMock }),
  getConvexWsClient: vi.fn().mockResolvedValue({ onUpdate: vi.fn().mockReturnValue(vi.fn()) }),
}));

vi.mock('../../infrastructure/machine/detection.js', () => ({
  detectAvailableHarnesses: vi.fn().mockResolvedValue(['opencode-sdk']),
  detectHarnessVersions: vi.fn().mockResolvedValue({}),
}));

// The workspace-state outbox opens a durable SQLite file under the home directory.
vi.mock('../infrastructure/outbox/workspace-state-outbox.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createWorkspaceStateOutboxRegistry: () => ({
    enqueue: async () => undefined,
    enqueueAndWait: async () => ({ applied: true }),
    flushNow: async () => undefined,
    stop: async () => undefined,
    stopAll: async () => undefined,
  }),
}));

vi.mock('../../utils/error-formatting.js', () => ({
  isNetworkError: vi.fn().mockReturnValue(false),
  formatConnectivityError: vi.fn(),
}));

vi.mock('../../version.js', () => ({
  getVersion: vi.fn().mockReturnValue('1.0.0-test'),
}));

vi.mock('./agent-lifecycle-outbox-runtime.js', () => ({
  createAgentLifecycleOutboxForSession: vi.fn(() => ({ enqueue: vi.fn(), stopAll: vi.fn() })),
  enqueueAgentLifecycleFact: vi.fn(),
}));

vi.mock('../services/service-interfaces.js', async (importOriginal) => {
  const { Effect } = await import('effect');
  return {
    ...(await importOriginal<object>()),
    reapOrphanedProcessGroups: vi.fn().mockResolvedValue({ reaped: 0, checked: 0 }),
    reapOrphanedProcessGroupsEffect: Effect.succeed({ reaped: 0, checked: 0 }),
    trackChildPid: vi.fn(),
    untrackChildPid: vi.fn(),
  };
});

vi.mock('../infrastructure/local/harness/services/opencode-sdk/index.js', () => ({
  OpenCodeSdkAgentService: class MockOpenCodeSdkAgentService {
    isInstalled = vi.fn().mockResolvedValue(false);
    getVersion = vi.fn().mockResolvedValue(null);
    listModels = vi.fn().mockResolvedValue([]);
    spawn = vi.fn();
    stop = vi.fn();
    isAlive = vi.fn();
    getTrackedProcesses = vi.fn().mockReturnValue([]);
    untrack = vi.fn();
  },
}));

vi.mock('../../utils/format-timestamp.js', () => ({
  formatTimestamp: vi.fn().mockReturnValue('2026-01-01 00:00:00'),
}));

vi.mock('../infrastructure/local/process/output-store.js', () => ({
  cleanOrphanTempFiles: vi.fn().mockResolvedValue(0),
}));

let testHome: string;
let initDaemon: typeof initDaemonFunction;
let api: typeof apiType;

function machineConfigPath(): string {
  return join(testHome, '.chatroom', 'machine.json');
}

function writeMachineConfig(): void {
  mkdirSync(join(testHome, '.chatroom'), { recursive: true });
  writeFileSync(
    machineConfigPath(),
    JSON.stringify(
      {
        version: '1',
        machines: {
          [CONVEX_URL]: {
            machineId: OLD_ID,
            hostname: 'Mac.lan',
            os: 'darwin',
            registeredAt: '2026-04-28T04:17:44.156Z',
            lastSyncedAt: '2026-04-28T04:17:44.156Z',
            availableHarnesses: ['opencode-sdk'],
            harnessVersions: {},
          },
          [OTHER_URL]: {
            machineId: OTHER_ID,
            hostname: 'other-host',
            os: 'linux',
            registeredAt: '2026-02-02T00:00:00.000Z',
            lastSyncedAt: '2026-02-02T00:00:00.000Z',
            availableHarnesses: [],
            harnessVersions: {},
          },
        },
      },
      null,
      2
    ),
    'utf-8'
  );
}

function readMachineConfig(): {
  machines: Record<string, { machineId: string; hostname: string; os: string }>;
} {
  return JSON.parse(readFileSync(machineConfigPath(), 'utf-8')) as {
    machines: Record<string, { machineId: string; hostname: string; os: string }>;
  };
}

function endpointIs(endpoint: unknown, reference: unknown): boolean {
  return getFunctionName(endpoint as never) === getFunctionName(reference as never);
}

function ownershipConflict(): ConvexError<{ code: string; message: string }> {
  return new ConvexError({
    code: 'MACHINE_OWNED_BY_ANOTHER_USER',
    message: `machineId "${OLD_ID}" is already registered to another user on this deployment.`,
  });
}

function registerCalls(): unknown[][] {
  return mutationMock.mock.calls.filter(([endpoint]) =>
    endpointIs(endpoint, api.machines.register)
  );
}

beforeAll(async () => {
  testHome = mkdtempSync(join(tmpdir(), 'chatroom-rotation-'));
  vi.stubEnv(USER_DIR_ENV, testHome);
  writeMachineConfig();
  mkdirSync(join(testHome, '.chatroom', 'machines', 'state'), { recursive: true });
  writeFileSync(join(testHome, '.chatroom', 'machines', 'state', `${OLD_ID}.json`), '{}', 'utf-8');

  ({ initDaemon } = await import('./init-daemon.js'));
  ({ api } = await import('../../api.js'));
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(isNetworkError).mockReturnValue(false);
  writeMachineConfig();

  mutationMock.mockImplementation((endpoint: unknown, args?: Record<string, unknown>) => {
    if (endpointIs(endpoint, api.machines.register) && args?.machineId === OLD_ID) {
      return Promise.reject(ownershipConflict());
    }
    if (endpointIs(endpoint, api.commands.reapOrphansForDaemonRestart)) {
      return Promise.resolve({ reapedCount: 0 });
    }
    if (args && 'fact' in args) {
      return Promise.resolve({ success: true, clearedCount: 0 });
    }
    return Promise.resolve(undefined);
  });
  queryMock.mockImplementation((endpoint: unknown) => {
    if (endpointIs(endpoint, api.cliAuth.validateSession)) {
      return Promise.resolve({ valid: true, userId: 'user-1', userName: 'Test User' });
    }
    if (endpointIs(endpoint, api.machines.getMachineModels)) {
      return Promise.resolve({ availableModels: {} });
    }
    return Promise.resolve(undefined);
  });
});

afterAll(() => {
  rmSync(testHome, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('initDaemon machine identity rotation', () => {
  it('rotates a foreign-owned id, writes it to machine.json, and comes online with it', async () => {
    const ctx = await initDaemon({ ownerUserId: 'user-1' });

    const file = readMachineConfig();
    const newId = file.machines[CONVEX_URL]?.machineId;
    expect(newId).toBeDefined();
    expect(newId).not.toBe(OLD_ID);
    expect(newId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

    // hostname and OS survive; the other deployment entry is untouched.
    expect(file.machines[CONVEX_URL]?.hostname).toBe('Mac.lan');
    expect(file.machines[CONVEX_URL]?.os).toBe('darwin');
    expect(file.machines[OTHER_URL]?.machineId).toBe(OTHER_ID);

    const registers = registerCalls();
    expect(registers).toHaveLength(2);
    expect(registers[0]?.[1]).toMatchObject({ machineId: OLD_ID });
    expect(registers[1]?.[1]).toMatchObject({ machineId: newId });

    const markOnline = mutationMock.mock.calls.find(([endpoint]) =>
      endpointIs(endpoint, api.machines.markDaemonOnline)
    );
    expect(markOnline?.[1]).toMatchObject({ machineId: newId });

    const models = queryMock.mock.calls.find(([endpoint]) =>
      endpointIs(endpoint, api.machines.getMachineModels)
    );
    expect(models?.[1]).toMatchObject({ machineId: newId });

    expect(ctx.machineId).toBe(newId);
    expect(ctx.config?.machineId).toBe(newId);

    // Old machine-scoped local state is abandoned in place, not deleted.
    expect(existsSync(join(testHome, '.chatroom', 'machines', 'state', `${OLD_ID}.json`))).toBe(
      true
    );
  });

  it('logs the old id, the new id, the reason, and the abandoned-state consequence', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await initDaemon({ ownerUserId: 'user-1' });

    const newId = readMachineConfig().machines[CONVEX_URL]?.machineId;
    const text = logSpy.mock.calls.map((call) => call.join(' ')).join('\n');
    expect(text).toContain(OLD_ID);
    expect(text).toContain(newId);
    expect(text).toContain('is no longer used');
    expect(text).toContain('Chatrooms bound to this machine identity must be rebound');

    // The reason precedes the abandoned-state consequence, so the log states
    // why the identity changed before the daemon retries.
    const reason = 'is already registered to another user on this deployment';
    expect(text).toContain(reason);
    expect(text.indexOf(reason)).toBeLessThan(text.indexOf('is no longer used'));

    logSpy.mockRestore();
  });

  it('leaves machine.json unchanged on a second start after a rotation', async () => {
    await initDaemon({ ownerUserId: 'user-1' });
    const firstId = readMachineConfig().machines[CONVEX_URL]?.machineId;
    expect(firstId).toBeDefined();
    expect(firstId).not.toBe(OLD_ID);
    expect(rotateMachineIdentitySpy).toHaveBeenCalledTimes(1);
    const firstStartRegisters = registerCalls().length;

    const ctx = await initDaemon({ ownerUserId: 'user-1' });

    expect(readMachineConfig().machines[CONVEX_URL]?.machineId).toBe(firstId);
    expect(registerCalls()).toHaveLength(firstStartRegisters + 1);
    expect(registerCalls()[firstStartRegisters]?.[1]).toMatchObject({ machineId: firstId });
    expect(ctx.machineId).toBe(firstId);
    expect(rotateMachineIdentitySpy).toHaveBeenCalledTimes(1);
  });

  it('registers the rotated id on the next attempt after a network failure', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(isNetworkError).mockImplementation(
      (error) => error instanceof Error && error.message === 'fetch failed'
    );
    let networkFailures = 1;

    mutationMock.mockImplementation((endpoint: unknown, args?: Record<string, unknown>) => {
      if (endpointIs(endpoint, api.machines.register)) {
        if (args?.machineId === OLD_ID) return Promise.reject(ownershipConflict());
        if (networkFailures > 0) {
          networkFailures -= 1;
          return Promise.reject(new Error('fetch failed'));
        }
        return Promise.resolve(undefined);
      }
      if (endpointIs(endpoint, api.commands.reapOrphansForDaemonRestart)) {
        return Promise.resolve({ reapedCount: 0 });
      }
      if (args && 'fact' in args) {
        return Promise.resolve({ success: true, clearedCount: 0 });
      }
      return Promise.resolve(undefined);
    });

    const initPromise = initDaemon({ ownerUserId: 'user-1' });
    await vi.advanceTimersByTimeAsync(10_000);
    const ctx = await initPromise;

    const newId = readMachineConfig().machines[CONVEX_URL]?.machineId;
    const ids = registerCalls().map(
      (call) => (call[1] as { machineId: string } | undefined)?.machineId
    );
    expect(ids).toEqual([OLD_ID, newId, newId]);

    const markOnline = mutationMock.mock.calls.find(([endpoint]) =>
      endpointIs(endpoint, api.machines.markDaemonOnline)
    );
    expect(markOnline?.[1]).toMatchObject({ machineId: newId });
    expect(ctx.machineId).toBe(newId);
  });
});
