import { formatDaemonStartCommand } from '@workspace/shared/domain/daemon-lifecycle';
import type {
  DaemonHealthView,
  DaemonStatusSnapshot,
} from '@workspace/shared/domain/daemon-lifecycle';
import { describe, expect, it, vi } from 'vitest';

import type { CommandResult } from './command-runner';
import { createDaemonMonitor } from './daemon-monitor';
import type { ResolvedTools } from './tool-resolver';

const URL = 'http://127.0.0.1:18765';
const OTHER_URL = 'http://127.0.0.1:28765';

function snapshot(overrides: Partial<DaemonStatusSnapshot> = {}): DaemonStatusSnapshot {
  return {
    state: 'installed_and_stopped',
    daemonUrl: URL,
    daemonUrlIssue: null,
    cliVersion: '1.187.1',
    daemonVersion: null,
    daemonPid: null,
    latestVersion: '1.187.2',
    ownerUserId: 'user-1',
    machineOwnership: 'owned',
    inAppActions: true,
    prerequisites: [],
    failure: null,
    restart: { count: 0, lastRestartAt: null, consecutive: 0, limit: 5 },
    actions: { canStart: true, canRestart: false, canUpdate: false },
    ...overrides,
  };
}

const TOOLS: ResolvedTools = {
  node: '/bin/node',
  npm: '/bin/npm',
  chatroom: '/bin/chatroom',
  pathEnv: '/bin:/usr/local/bin',
};

const UNREACHABLE: DaemonHealthView = {
  reachable: false,
  serviceMatched: false,
  version: null,
  pid: null,
};

type Run = (
  executable: string,
  args: readonly string[],
  options: { timeoutMs: number; env: NodeJS.ProcessEnv }
) => Promise<CommandResult>;

function okResult(value: unknown): CommandResult {
  return { exitCode: 0, stdout: JSON.stringify(value), stderr: '' };
}

function createHarness(
  options: {
    tools?: ResolvedTools;
    owner?: string | null;
    health?: DaemonHealthView;
    platform?: NodeJS.Platform;
  } = {}
) {
  let runImpl: Run = async () => ({ exitCode: 0, stdout: '', stderr: '' });
  const run = vi.fn(
    (
      executable: string,
      args: readonly string[],
      opts: { timeoutMs: number; env: NodeJS.ProcessEnv }
    ) => runImpl(executable, args, opts)
  );
  const resolve = vi.fn(async () => options.tools ?? TOOLS);
  const probe = vi.fn(async () => options.health ?? UNREACHABLE);
  const read = vi.fn(async () => (options.owner === undefined ? 'user-1' : options.owner));
  const monitor = createDaemonMonitor({
    commands: { run },
    tools: { resolve },
    health: { probe },
    signedInUser: { read },
    platform: options.platform ?? 'darwin',
  });
  const emitted: DaemonStatusSnapshot[] = [];
  monitor.subscribe((next) => emitted.push(next));
  return {
    monitor,
    run,
    resolve,
    probe,
    read,
    emitted,
    setRun: (next: Run) => {
      runImpl = next;
    },
  };
}

describe('detect with the CLI present', () => {
  it('runs only the CLI status command and applies the returned snapshot', async () => {
    const fromCli = snapshot({
      state: 'running_and_current',
      daemonVersion: '1.187.1',
      daemonPid: 100,
      actions: { canStart: false, canRestart: true, canUpdate: false },
    });
    const h = createHarness();
    h.setRun(async () => okResult(fromCli));

    await h.monitor.detect(URL);

    expect(h.run).toHaveBeenCalledTimes(1);
    expect(h.run).toHaveBeenCalledWith(
      '/bin/chatroom',
      [
        'machine',
        'daemon',
        'status',
        '--format',
        'json',
        '--daemon-url',
        URL,
        '--owner-user-id',
        'user-1',
      ],
      expect.objectContaining({
        timeoutMs: 20_000,
        env: expect.objectContaining({ PATH: TOOLS.pathEnv }),
      })
    );
    expect(h.emitted[0]).toMatchObject({ state: 'unknown', daemonUrl: URL });
    expect(h.monitor.getSnapshot()).toEqual(fromCli);
    expect(h.probe).not.toHaveBeenCalled();
  });

  it('omits --owner-user-id when the webapp marker is empty', async () => {
    const h = createHarness({ owner: null });
    h.setRun(async () => okResult(snapshot()));

    await h.monitor.detect(URL);

    expect(h.run.mock.calls[0]?.[1]).toEqual([
      'machine',
      'daemon',
      'status',
      '--format',
      'json',
      '--daemon-url',
      URL,
    ]);
  });

  it('omits --owner-user-id when the webapp marker has shell characters', async () => {
    const h = createHarness({ owner: 'user-1 && calc' });
    h.setRun(async () => okResult(snapshot()));

    await h.monitor.detect(URL);

    expect(h.run.mock.calls[0]?.[1]).toEqual([
      'machine',
      'daemon',
      'status',
      '--format',
      'json',
      '--daemon-url',
      URL,
    ]);
  });
});

describe('detect without a usable CLI', () => {
  it('derives not_installed when the CLI is missing and probes node, npm and health', async () => {
    const h = createHarness({
      tools: { node: '/bin/node', npm: '/bin/npm', chatroom: null, pathEnv: '/bin' },
    });
    h.setRun(async (executable, args) => {
      if (executable === '/bin/node' && args[0] === '--version') {
        return { exitCode: 0, stdout: 'v22.16.0\n', stderr: '' };
      }
      return { exitCode: 0, stdout: '10.9.0\n', stderr: '' };
    });

    await h.monitor.detect(URL);

    const result = h.monitor.getSnapshot();
    expect(result.state).toBe('not_installed');
    expect(result.inAppActions).toBe(true);
    expect(h.emitted).toHaveLength(2);
    expect(h.probe).toHaveBeenCalledWith(URL);
    expect(h.run).toHaveBeenCalledWith(
      '/bin/node',
      ['--version'],
      expect.objectContaining({ timeoutMs: 5_000 })
    );
    expect(h.run).toHaveBeenCalledWith(
      '/bin/npm',
      ['--version'],
      expect.objectContaining({ timeoutMs: 5_000 })
    );
    expect(h.run.mock.calls.some((call) => call[0] === '/bin/chatroom')).toBe(false);
    const byId = new Map(result.prerequisites.map((check) => [check.id, check]));
    expect(byId.get('node')).toMatchObject({ ok: true });
    expect(byId.get('npm')).toMatchObject({ ok: true });
    expect(byId.get('chatroom_cli')).toMatchObject({
      ok: false,
      reason: 'cli_missing',
      action: { kind: 'copy_command', command: 'npm install -g chatroom-cli@latest' },
    });
    expect(byId.get('sign_in')).toMatchObject({
      ok: false,
      reason: 'sign_in_missing',
      action: { kind: 'copy_command', command: 'chatroom auth login --owner-user-id user-1' },
    });
    expect(byId.get('daemon')).toMatchObject({
      ok: false,
      reason: 'daemon_stopped',
      action: {
        kind: 'copy_command',
        command: 'chatroom machine daemon start --owner-user-id user-1',
      },
    });
  });

  it('sets inAppActions false on Windows', async () => {
    const h = createHarness({
      platform: 'win32',
      tools: { node: null, npm: null, chatroom: null, pathEnv: '' },
    });

    await h.monitor.detect(URL);

    expect(h.monitor.getSnapshot()).toMatchObject({
      state: 'not_installed',
      inAppActions: false,
    });
  });

  it('reports cli_unsupported when status fails but the CLI reports a version', async () => {
    const h = createHarness({
      health: { reachable: true, serviceMatched: true, version: '0.9.0', pid: 77 },
    });
    h.setRun(async (executable, args) => {
      if (args.includes('status')) return { exitCode: 1, stdout: '', stderr: 'old CLI' };
      if (executable === '/bin/chatroom') return { exitCode: 0, stdout: '0.9.0\n', stderr: '' };
      if (executable === '/bin/node') return { exitCode: 0, stdout: 'v22.16.0\n', stderr: '' };
      return { exitCode: 0, stdout: '10.0.0\n', stderr: '' };
    });

    await h.monitor.detect(URL);

    const result = h.monitor.getSnapshot();
    expect(result.state).toBe('failed');
    expect(result.cliVersion).toBe('0.9.0');
    expect(result.failure).toEqual({
      code: 'PREREQUISITE_MISSING',
      detail: 'chatroom_cli',
      fallbackCommand: 'npm install -g chatroom-cli@latest',
    });
    const chatroomCheck = result.prerequisites.find((check) => check.id === 'chatroom_cli');
    expect(chatroomCheck).toMatchObject({ ok: false, reason: 'cli_unsupported' });
    expect(h.run).toHaveBeenCalledWith(
      '/bin/chatroom',
      ['--version'],
      expect.objectContaining({ timeoutMs: 5_000 })
    );
  });

  it('reports not_installed when the status command fails and --version is unreadable', async () => {
    const h = createHarness();
    h.setRun(async () => ({ exitCode: 1, stdout: '', stderr: 'broken' }));

    await h.monitor.detect(URL);

    expect(h.monitor.getSnapshot().state).toBe('not_installed');
  });

  it('falls back when the status command prints malformed JSON', async () => {
    const h = createHarness({
      health: { reachable: true, serviceMatched: true, version: '1.187.1', pid: 77 },
    });
    h.setRun(async (executable, args) => {
      if (args.includes('status')) return { exitCode: 0, stdout: 'not json', stderr: '' };
      if (executable === '/bin/chatroom') return { exitCode: 0, stdout: '1.187.1\n', stderr: '' };
      if (executable === '/bin/node') return { exitCode: 0, stdout: 'v22.16.0\n', stderr: '' };
      return { exitCode: 0, stdout: '10.0.0\n', stderr: '' };
    });

    await h.monitor.detect(URL);

    const result = h.monitor.getSnapshot();
    expect(result.state).toBe('failed');
    expect(result.prerequisites.find((check) => check.id === 'chatroom_cli')).toMatchObject({
      reason: 'cli_unsupported',
    });
  });

  it('keeps installed_and_stopped with a cli_unsupported row when the daemon is not reachable', async () => {
    const h = createHarness();
    h.setRun(async (executable, args) => {
      if (args.includes('status')) return { exitCode: 1, stdout: '', stderr: 'old CLI' };
      if (executable === '/bin/chatroom') return { exitCode: 0, stdout: '0.9.0\n', stderr: '' };
      if (executable === '/bin/node') return { exitCode: 0, stdout: 'v22.16.0\n', stderr: '' };
      return { exitCode: 0, stdout: '10.0.0\n', stderr: '' };
    });

    await h.monitor.detect(URL);

    const result = h.monitor.getSnapshot();
    expect(result.state).toBe('installed_and_stopped');
    expect(result.actions).toEqual({ canStart: false, canRestart: false, canUpdate: false });
    expect(result.prerequisites.find((check) => check.id === 'chatroom_cli')).toMatchObject({
      reason: 'cli_unsupported',
    });
  });

  it('reports a non-local daemon URL without probing health', async () => {
    const h = createHarness({
      tools: { node: '/bin/node', npm: '/bin/npm', chatroom: null, pathEnv: '/bin' },
    });
    h.setRun(async (executable) =>
      executable === '/bin/node'
        ? { exitCode: 0, stdout: 'v22.16.0\n', stderr: '' }
        : { exitCode: 0, stdout: '10.0.0\n', stderr: '' }
    );

    await h.monitor.detect('https://example.com:18765');

    const result = h.monitor.getSnapshot();
    expect(h.probe).not.toHaveBeenCalled();
    expect(result.daemonUrlIssue).toBe('not_local');
    const daemonCheck = result.prerequisites.find((check) => check.id === 'daemon');
    expect(daemonCheck).toMatchObject({
      ok: false,
      reason: 'daemon_not_local',
      action: { kind: 'open_settings' },
    });
  });
});

describe('detection ordering', () => {
  it('ignores a stale detection result that finishes last', async () => {
    let releaseFirst: (tools: ResolvedTools) => void = () => undefined;
    const firstResolve = new Promise<ResolvedTools>((resolve) => {
      releaseFirst = resolve;
    });
    const h = createHarness();
    h.resolve.mockImplementationOnce(() => firstResolve);
    const second = snapshot({
      state: 'running_and_current',
      daemonUrl: OTHER_URL,
      actions: { canStart: false, canRestart: true, canUpdate: false },
    });
    h.setRun(async () => okResult(second));

    const first = h.monitor.detect(URL);
    await h.monitor.detect(OTHER_URL);
    releaseFirst(TOOLS);
    await first;

    expect(h.run).toHaveBeenCalledTimes(1);
    expect(h.monitor.getSnapshot()).toEqual(second);
  });

  it('ignores a detection request while an action is in flight', async () => {
    let releaseAction: (result: CommandResult) => void = () => undefined;
    let signalStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const h = createHarness();
    h.setRun(async (_executable, args) => {
      if (args.includes('status')) return okResult(snapshot());
      signalStarted();
      return new Promise<CommandResult>((resolve) => {
        releaseAction = resolve;
      });
    });
    await h.monitor.detect(URL);
    h.resolve.mockClear();

    const action = h.monitor.start(URL);
    await started;
    await h.monitor.detect(URL);

    expect(h.monitor.getSnapshot().state).toBe('starting');
    expect(h.resolve).toHaveBeenCalledTimes(1);

    const running = snapshot({
      state: 'running_and_current',
      actions: { canStart: false, canRestart: true, canUpdate: false },
    });
    releaseAction(okResult({ ok: true, snapshot: running }));
    await action;

    expect(h.monitor.getSnapshot()).toEqual(running);
  });

  it('stops notifying after unsubscribe', async () => {
    const h = createHarness();
    h.setRun(async () => okResult(snapshot()));
    const seen: DaemonStatusSnapshot[] = [];
    const unsubscribe = h.monitor.subscribe((next) => seen.push(next));

    unsubscribe();
    await h.monitor.detect(URL);

    expect(seen).toHaveLength(0);
    expect(h.monitor.getSnapshot().state).toBe('installed_and_stopped');
  });
});

describe('actions', () => {
  const actionCases = [
    {
      action: 'start' as const,
      progress: 'starting' as const,
      timeoutMs: 120_000,
      args: [
        'machine',
        'daemon',
        'start',
        '--background',
        '--format',
        'json',
        '--daemon-url',
        URL,
        '--owner-user-id',
        'user-1',
      ],
      initial: snapshot({
        state: 'installed_and_stopped',
        actions: { canStart: true, canRestart: false, canUpdate: false },
      }),
    },
    {
      action: 'restart' as const,
      progress: 'restarting' as const,
      timeoutMs: 120_000,
      args: [
        'machine',
        'daemon',
        'restart',
        '--format',
        'json',
        '--daemon-url',
        URL,
        '--owner-user-id',
        'user-1',
      ],
      initial: snapshot({
        state: 'running_and_current',
        daemonVersion: '1.187.1',
        actions: { canStart: false, canRestart: true, canUpdate: false },
      }),
    },
    {
      action: 'update' as const,
      progress: 'updating' as const,
      timeoutMs: 300_000,
      args: [
        'machine',
        'daemon',
        'update',
        '--format',
        'json',
        '--daemon-url',
        URL,
        '--owner-user-id',
        'user-1',
      ],
      initial: snapshot({
        state: 'running_and_update_available',
        daemonVersion: '1.187.1',
        actions: { canStart: false, canRestart: true, canUpdate: true },
      }),
    },
  ];

  it.each(actionCases)(
    '$action builds the exact CLI command and applies the result snapshot',
    async ({ action, progress, timeoutMs, args, initial }) => {
      const result = snapshot({
        state: 'running_and_current',
        daemonVersion: '1.187.1',
        actions: { canStart: false, canRestart: true, canUpdate: false },
      });
      const h = createHarness();
      h.setRun(async (_executable, callArgs) =>
        callArgs.includes('status') ? okResult(initial) : okResult({ ok: true, snapshot: result })
      );
      await h.monitor.detect(URL);
      h.run.mockClear();
      h.emitted.length = 0;

      await h.monitor[action](URL);

      expect(h.run).toHaveBeenCalledTimes(1);
      expect(h.run).toHaveBeenCalledWith(
        '/bin/chatroom',
        args,
        expect.objectContaining({
          timeoutMs,
          env: expect.objectContaining({ PATH: TOOLS.pathEnv }),
        })
      );
      expect(h.emitted).toEqual([
        {
          ...initial,
          state: progress,
          failure: null,
          actions: { canStart: false, canRestart: false, canUpdate: false },
        },
        result,
      ]);
    }
  );

  it('applies the result snapshot even when the CLI exits non-zero', async () => {
    const failed = snapshot({
      state: 'failed',
      failure: { code: 'START_FAILED', detail: null, fallbackCommand: null },
      actions: { canStart: true, canRestart: false, canUpdate: false },
    });
    const h = createHarness();
    h.setRun(async (_executable, args) =>
      args.includes('status')
        ? okResult(snapshot())
        : { exitCode: 1, stdout: JSON.stringify({ ok: false, snapshot: failed }), stderr: '' }
    );
    await h.monitor.detect(URL);

    await h.monitor.start(URL);

    expect(h.monitor.getSnapshot()).toEqual(failed);
  });

  it.each([
    {
      action: 'start' as const,
      initial: snapshot({ actions: { canStart: true, canRestart: false, canUpdate: false } }),
      code: 'START_FAILED',
      fallback: formatDaemonStartCommand('user-1'),
    },
    {
      action: 'restart' as const,
      initial: snapshot({
        state: 'running_and_current',
        actions: { canStart: false, canRestart: true, canUpdate: false },
      }),
      code: 'RESTART_FAILED',
      fallback: formatDaemonStartCommand('user-1'),
    },
    {
      action: 'update' as const,
      initial: snapshot({
        state: 'running_and_update_available',
        actions: { canStart: false, canRestart: false, canUpdate: true },
      }),
      code: 'UPDATE_INSTALL_FAILED',
      fallback: 'npm install -g chatroom-cli@latest',
    },
  ])(
    '$action emits a failed snapshot when the CLI returns no result',
    async ({ action, initial, code, fallback }) => {
      const h = createHarness();
      h.setRun(async (_executable, args) =>
        args.includes('status')
          ? okResult(initial)
          : { exitCode: 2, stdout: 'not json', stderr: 'boom' }
      );
      await h.monitor.detect(URL);
      h.run.mockClear();

      await h.monitor[action](URL);

      expect(h.monitor.getSnapshot()).toMatchObject({
        state: 'failed',
        actions: initial.actions,
        failure: { code, detail: 'exit_code=2', fallbackCommand: fallback },
      });
    }
  );

  it('blocks every action when the snapshot actions are false', async () => {
    const blocked = snapshot({
      state: 'installed_and_stopped',
      actions: { canStart: false, canRestart: false, canUpdate: false },
    });
    const h = createHarness();
    h.setRun(async () => okResult(blocked));
    await h.monitor.detect(URL);
    h.run.mockClear();
    h.emitted.length = 0;

    await h.monitor.start(URL);
    await h.monitor.restart(URL);
    await h.monitor.update(URL);

    expect(h.run).not.toHaveBeenCalled();
    expect(h.emitted).toHaveLength(0);
    expect(h.monitor.getSnapshot()).toEqual(blocked);
  });
});
