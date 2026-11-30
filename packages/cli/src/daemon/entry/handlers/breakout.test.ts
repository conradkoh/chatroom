import { describe, expect, it, vi } from 'vitest';

import type { BreakoutRuntimeReport, BreakoutEnsureDeps, BreakoutStopDeps } from './breakout.js';
import { handleBreakoutEnsure, handleBreakoutStop } from './breakout.js';
import { BreakoutRuntimeError } from '../../infrastructure/local/breakout/breakout-errors.js';
import type { BreakoutRuntimeSpec } from '../../infrastructure/local/breakout/breakout-runtime-registry.js';

const CHATROOM = 'room1';
const WORKSPACE = '/home/u/.chatroom/breakout/rooms/room1/workspace';
const IMAGE = 'ghcr.io/conradkoh/chatroom-breakout:1.2.3';

function liveSpec(overrides: Partial<BreakoutRuntimeSpec> = {}): BreakoutRuntimeSpec {
  return {
    chatroomId: CHATROOM,
    parentChatroomId: 'parent1',
    lifecycle: 'provisioning',
    generation: 1,
    containerName: 'chatroom-breakout-room1',
    seed: { workingDir: '/parent/repo', workspaceId: 'ws1' },
    ...overrides,
  };
}

/** Stub ports for the ensure handler: every side effect is recorded, every answer is scripted. */
function ensureDeps(overrides: Partial<BreakoutEnsureDeps> = {}) {
  const reports: BreakoutRuntimeReport[] = [];
  const effects = {
    seedWorkspace: vi.fn(async () => ({ ok: true as const, branch: 'breakout/room1' })),
    ensureContainer: vi.fn(async (_spec: unknown, onStep: (step: 'pulling_image') => void) => {
      onStep('pulling_image');
      return { ok: true as const };
    }),
    ensureSession: vi.fn(async () => ({ sessionId: 's1', generation: 1 })),
    stopContainer: vi.fn(async () => undefined),
  };
  const deps: BreakoutEnsureDeps = {
    getRoomSpec: vi.fn(async () => liveSpec()),
    detect: vi.fn(async () => ({
      _tag: 'Ready' as const,
      serverVersion: '29.4.0',
      operatingSystem: 'OrbStack',
    })),
    getCredentials: vi.fn(async () => ({
      anthropic: { kind: 'oauth_token' as const, secret: 'sk-ant-oat-x', updatedAt: 1 },
    })),
    seedWorkspace: effects.seedWorkspace,
    ensureContainer: effects.ensureContainer,
    ensureSession: effects.ensureSession,
    writeReport: vi.fn(async (report: BreakoutRuntimeReport) => {
      reports.push(report);
      return { ignored: false as const };
    }),
    stopContainer: effects.stopContainer,
    listContainers: vi.fn(async () => []),
    imageRef: IMAGE,
    workspaceDir: () => WORKSPACE,
    homeVolume: () => 'chatroom-breakout-room1-home',
    machineId: 'machine-1',
    convexUrl: 'http://127.0.0.1:3210',
    hostUid: 501,
    hostGid: 20,
    runningCap: 3,
    ...overrides,
  };
  return { deps, reports, effects };
}

const ENSURE = { chatroomId: CHATROOM, generation: 1 };

describe('handleBreakoutEnsure', () => {
  it('provisions a live room and reports seeding, pulling, then running', async () => {
    const { deps, reports, effects } = ensureDeps();

    await handleBreakoutEnsure(deps, ENSURE);

    expect(reports).toEqual([
      { kind: 'progress', step: 'seeding' },
      { kind: 'progress', step: 'pulling_image' },
      { kind: 'running', workingDir: WORKSPACE, imageRef: IMAGE },
    ]);
    expect(effects.seedWorkspace).toHaveBeenCalledWith({
      sourceWorkingDir: '/parent/repo',
      targetDir: WORKSPACE,
      chatroomId: CHATROOM,
    });
    expect(effects.stopContainer).not.toHaveBeenCalled();
  });

  it('refuses a room when three other rooms already run: only the cap failure is reported', async () => {
    const { deps, reports, effects } = ensureDeps({
      listContainers: vi.fn(async () => [
        { chatroomId: 'other1', containerName: 'chatroom-breakout-other1', running: true },
        { chatroomId: 'other2', containerName: 'chatroom-breakout-other2', running: true },
        { chatroomId: 'other3', containerName: 'chatroom-breakout-other3', running: true },
      ]),
    });

    await handleBreakoutEnsure(deps, ENSURE);

    expect(reports).toEqual([
      expect.objectContaining({ kind: 'failed', code: 'BREAKOUT_RUNNING_CAP_REACHED' }),
    ]);
    expect(effects.seedWorkspace).not.toHaveBeenCalled();
    expect(effects.ensureContainer).not.toHaveBeenCalled();
    expect(effects.ensureSession).not.toHaveBeenCalled();
  });

  it('does not count this room’s own running container against the cap', async () => {
    const { deps, reports } = ensureDeps({
      listContainers: vi.fn(async () => [
        { chatroomId: 'other1', containerName: 'chatroom-breakout-other1', running: true },
        { chatroomId: 'other2', containerName: 'chatroom-breakout-other2', running: true },
        { chatroomId: CHATROOM, containerName: 'chatroom-breakout-room1', running: true },
      ]),
    });

    await handleBreakoutEnsure(deps, ENSURE);

    expect(reports.at(-1)).toMatchObject({ kind: 'running' });
  });

  it('does nothing for a retired room', async () => {
    const { deps, reports, effects } = ensureDeps({
      getRoomSpec: vi.fn(async () => liveSpec({ lifecycle: 'retired' })),
    });

    await handleBreakoutEnsure(deps, ENSURE);

    expect(reports).toEqual([]);
    expect(effects.seedWorkspace).not.toHaveBeenCalled();
  });

  it('does nothing for an unknown room', async () => {
    const { deps, reports } = ensureDeps({ getRoomSpec: vi.fn(async () => null) });

    await handleBreakoutEnsure(deps, ENSURE);

    expect(reports).toEqual([]);
  });

  it('ignores a stale command whose generation was superseded', async () => {
    const { deps, reports, effects } = ensureDeps({
      getRoomSpec: vi.fn(async () => liveSpec({ generation: 2 })),
    });

    await handleBreakoutEnsure(deps, { chatroomId: CHATROOM, generation: 1 });

    expect(reports).toEqual([]);
    expect(effects.seedWorkspace).not.toHaveBeenCalled();
  });

  it.each([
    ['EngineDown', { _tag: 'EngineDown' as const, reason: 'Cannot connect' }],
    ['NotInstalled', { _tag: 'NotInstalled' as const }],
  ])(
    'reports BREAKOUT_DOCKER_NOT_READY when Docker is %s, with no side effects',
    async (_name, detection) => {
      const { deps, reports, effects } = ensureDeps({ detect: vi.fn(async () => detection) });

      await handleBreakoutEnsure(deps, ENSURE);

      expect(reports).toEqual([
        expect.objectContaining({ kind: 'failed', code: 'BREAKOUT_DOCKER_NOT_READY' }),
      ]);
      expect(deps.getCredentials).not.toHaveBeenCalled();
      expect(effects.seedWorkspace).not.toHaveBeenCalled();
    }
  );

  it('admits a machine holding only the OpenCode credential', async () => {
    const { deps, reports } = ensureDeps({
      getCredentials: vi.fn(async () => ({
        opencode: { kind: 'api_key' as const, secret: 'sk-oc-x', updatedAt: 1 },
      })),
    });

    await handleBreakoutEnsure(deps, ENSURE);

    expect(reports).toEqual([
      { kind: 'progress', step: 'seeding' },
      { kind: 'progress', step: 'pulling_image' },
      { kind: 'running', workingDir: WORKSPACE, imageRef: IMAGE },
    ]);
  });

  it('reports BREAKOUT_HARNESS_CREDENTIAL_MISSING without seeding when no provider credential is stored', async () => {
    const { deps, reports, effects } = ensureDeps({ getCredentials: vi.fn(async () => ({})) });

    await handleBreakoutEnsure(deps, ENSURE);

    expect(reports).toEqual([
      expect.objectContaining({ kind: 'failed', code: 'BREAKOUT_HARNESS_CREDENTIAL_MISSING' }),
    ]);
    expect(effects.seedWorkspace).not.toHaveBeenCalled();
  });

  it('reports the seeder code and message when seeding fails', async () => {
    const { deps, reports, effects } = ensureDeps({
      seedWorkspace: vi.fn(async () => ({
        ok: false as const,
        code: 'BREAKOUT_SEED_FAILED' as const,
        message: 'no HEAD',
      })),
    });

    await handleBreakoutEnsure(deps, ENSURE);

    expect(reports).toEqual([
      { kind: 'progress', step: 'seeding' },
      { kind: 'failed', code: 'BREAKOUT_SEED_FAILED', message: 'no HEAD' },
    ]);
    expect(effects.ensureContainer).not.toHaveBeenCalled();
  });

  it('reports the container failure code when the container cannot start', async () => {
    const { deps, reports } = ensureDeps({
      ensureContainer: vi.fn(async () => ({
        ok: false as const,
        code: 'BREAKOUT_CONTAINER_START_FAILED' as const,
        message: 'boom',
      })),
    });

    await handleBreakoutEnsure(deps, ENSURE);

    expect(reports.at(-1)).toEqual({
      kind: 'failed',
      code: 'BREAKOUT_CONTAINER_START_FAILED',
      message: 'boom',
    });
  });

  it('reports the refusal when the backend will not mint a session for a retired room', async () => {
    const { deps, reports } = ensureDeps({
      ensureSession: vi.fn(async () => {
        throw new BreakoutRuntimeError('BREAKOUT_ROOM_RETIRED', 'retired');
      }),
    });

    await handleBreakoutEnsure(deps, ENSURE);

    expect(reports.at(-1)).toMatchObject({ kind: 'failed', code: 'BREAKOUT_ROOM_RETIRED' });
  });

  it('stops the container when the room is retired while it was provisioning', async () => {
    const { deps, effects } = ensureDeps({
      writeReport: vi.fn(async (report: BreakoutRuntimeReport) =>
        report.kind === 'running'
          ? { ignored: true as const, reason: 'retired' as const }
          : { ignored: false as const }
      ),
    });

    await handleBreakoutEnsure(deps, ENSURE);

    expect(effects.stopContainer).toHaveBeenCalledWith('chatroom-breakout-room1');
  });

  it('retries the running report once after a transient failure', async () => {
    const { deps, reports } = ensureDeps();
    let runningFailures = 0;
    deps.writeReport = vi.fn(async (report: BreakoutRuntimeReport) => {
      if (report.kind === 'running' && runningFailures === 0) {
        runningFailures += 1;
        throw new Error('network down');
      }
      reports.push(report);
      return { ignored: false as const };
    });

    await handleBreakoutEnsure(deps, ENSURE);

    const runningAttempts = vi
      .mocked(deps.writeReport)
      .mock.calls.filter(([report]) => report.kind === 'running');
    expect(runningAttempts).toHaveLength(2);
    expect(reports.at(-1)).toEqual({ kind: 'running', workingDir: WORKSPACE, imageRef: IMAGE });
  });

  it('writes the running report once when it succeeds', async () => {
    const { deps } = ensureDeps();

    await handleBreakoutEnsure(deps, ENSURE);

    const runningAttempts = vi
      .mocked(deps.writeReport)
      .mock.calls.filter(([report]) => report.kind === 'running');
    expect(runningAttempts).toHaveLength(1);
  });

  it('never throws when a report cannot be written', async () => {
    const { deps } = ensureDeps({
      writeReport: vi.fn(async () => Promise.reject(new Error('convex down'))),
    });

    await expect(handleBreakoutEnsure(deps, ENSURE)).resolves.toBeUndefined();
  });
});

function stopDeps(overrides: Partial<BreakoutStopDeps> = {}) {
  const reports: BreakoutRuntimeReport[] = [];
  const order: string[] = [];
  const deps: BreakoutStopDeps = {
    stopAgents: vi.fn(async () => {
      order.push('agents');
    }),
    stopContainer: vi.fn(async () => {
      order.push('container');
    }),
    clearSession: vi.fn(async () => {
      order.push('session');
    }),
    writeReport: vi.fn(async (report: BreakoutRuntimeReport) => {
      reports.push(report);
      order.push('report');
      return { ignored: false as const };
    }),
    ...overrides,
  };
  return { deps, reports, order };
}

describe('handleBreakoutStop', () => {
  it('stops agents, then the container, clears the session, and reports stopped', async () => {
    const { deps, reports, order } = stopDeps();

    await handleBreakoutStop(deps, { chatroomId: CHATROOM });

    expect(order).toEqual(['agents', 'container', 'session', 'report']);
    expect(deps.stopContainer).toHaveBeenCalledWith('chatroom-breakout-room1');
    expect(reports).toEqual([{ kind: 'stopped' }]);
  });

  it('still stops the container and reports stopped when stopping agents fails', async () => {
    const { deps, reports } = stopDeps({
      stopAgents: vi.fn(async () => {
        throw new Error('agent wedged');
      }),
    });

    await handleBreakoutStop(deps, { chatroomId: CHATROOM });

    expect(deps.stopContainer).toHaveBeenCalledWith('chatroom-breakout-room1');
    expect(reports).toEqual([{ kind: 'stopped' }]);
  });

  it('never throws when the report cannot be written', async () => {
    const { deps } = stopDeps({
      writeReport: vi.fn(async () => Promise.reject(new Error('offline'))),
    });

    await expect(handleBreakoutStop(deps, { chatroomId: CHATROOM })).resolves.toBeUndefined();
  });
});
