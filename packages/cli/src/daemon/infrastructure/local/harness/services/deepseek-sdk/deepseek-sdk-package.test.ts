import type { execFileSync, execSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  DEEPSEEK_MAIN_ROOM_PERMISSION_MODE,
  DEEPSEEK_NODE_RANGE,
  buildDeepseekChildEnv,
  deepseekHomePath,
  deepseekLaunchArgs,
  detectDeepseekInstallation,
  ensureDeepseekHome,
  nodeSatisfiesDeclaredRange,
  requireDeepseekLaunch,
  resetDeepseekNodeWarningForTests,
  resolveDshLaunchFromPath,
  warnNodeVersionOnce,
} from './deepseek-sdk-package.js';

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup) await cleanup();
  }
  vi.restoreAllMocks();
  resetDeepseekNodeWarningForTests();
});

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(join(tmpdir(), 'deepseek-package-test-'));
  cleanups.push(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  return dir;
}

interface FakeDshPaths {
  symlink: string;
  realPath: string;
  fakeExecSync: typeof execSync;
}

async function createFakeJsLauncher(dir: string): Promise<FakeDshPaths> {
  const entry = join(dir, 'lib-bin.js');
  await fs.writeFile(entry, '');
  const binDir = join(dir, 'bin');
  await fs.mkdir(binDir);
  const symlink = join(binDir, 'dsh');
  await fs.symlink(entry, symlink);
  const fakeExecSync = (() => Buffer.from(`${symlink}\n`)) as unknown as typeof execSync;
  return { symlink, realPath: realpathSync(entry), fakeExecSync };
}

async function createFakeNativeLauncher(dir: string): Promise<FakeDshPaths> {
  const native = join(dir, 'dsh-native', 'dsh');
  await fs.mkdir(dirname(native), { recursive: true });
  await fs.writeFile(native, '#!/bin/sh\n', { mode: 0o755 });
  const fakeExecSync = (() => Buffer.from(`${native}\n`)) as unknown as typeof execSync;
  return { symlink: native, realPath: realpathSync(native), fakeExecSync };
}

function pathMissError(status = 1, stderr = ''): Error {
  return Object.assign(new Error(`Command failed: which dsh`), {
    status,
    stderr: Buffer.from(stderr),
  });
}

describe('resolveDshLaunchFromPath', () => {
  it('returns missing for a terminal PATH miss (exit 1 with empty stderr)', () => {
    const fakeExecSync = (() => {
      throw pathMissError(1, '');
    }) as unknown as typeof execSync;
    expect(resolveDshLaunchFromPath(fakeExecSync)).toEqual({ status: 'missing' });
  });

  it('throws for an unexpected exec failure so the caller can classify it', () => {
    const fakeExecSync = (() => {
      throw pathMissError(2, 'permission denied');
    }) as unknown as typeof execSync;
    expect(() => resolveDshLaunchFromPath(fakeExecSync)).toThrow();
  });

  it('launches a JS entry under process.execPath with the real path as the script argument', async () => {
    const dir = await tempDir();
    const { symlink, realPath, fakeExecSync } = await createFakeJsLauncher(dir);
    expect(resolveDshLaunchFromPath(fakeExecSync)).toEqual({
      status: 'found',
      launcher: symlink,
      realPath,
      command: process.execPath,
      argsPrefix: [realPath],
    });
  });

  it('launches a native executable directly with no script argument', async () => {
    const dir = await tempDir();
    const { symlink, realPath, fakeExecSync } = await createFakeNativeLauncher(dir);
    expect(resolveDshLaunchFromPath(fakeExecSync)).toEqual({
      status: 'found',
      launcher: symlink,
      realPath,
      command: realPath,
      argsPrefix: [],
    });
  });
});

describe('detectDeepseekInstallation', () => {
  it('accepts the exact pinned version', async () => {
    const dir = await tempDir();
    const { realPath, fakeExecSync } = await createFakeJsLauncher(dir);
    const execFileSyncMock = vi.fn(() => Buffer.from('0.4.0-rc.2\n'));

    const detection = await detectDeepseekInstallation({
      execSync: fakeExecSync,
      execFileSync: execFileSyncMock as unknown as typeof execFileSync,
    });

    expect(detection.result).toEqual({ _tag: 'Installed' });
    expect(detection.version).toBe('0.4.0-rc.2');
    expect(detection.launch).toEqual({
      launcher: expect.any(String),
      realPath,
      command: process.execPath,
      argsPrefix: [realPath],
    });
    expect(execFileSyncMock).toHaveBeenCalledWith(
      process.execPath,
      [realPath, '--version'],
      expect.objectContaining({ timeout: 5000 })
    );
  });

  it('returns NotInstalled when no launcher is on PATH', async () => {
    const fakeExecSync = (() => {
      throw pathMissError(1, '');
    }) as unknown as typeof execSync;
    const detection = await detectDeepseekInstallation({
      execSync: fakeExecSync,
      execFileSync: vi.fn() as unknown as typeof execFileSync,
    });
    expect(detection.result).toEqual({ _tag: 'NotInstalled' });
  });

  it.each(['0.2.0', '0.3.0-rc.4', '0.4.0-rc.1', '0.4.0'])(
    'refuses %s with the found version, the pinned version, and the remedy',
    async (found) => {
      const dir = await tempDir();
      const { fakeExecSync } = await createFakeJsLauncher(dir);
      const detection = await detectDeepseekInstallation({
        execSync: fakeExecSync,
        execFileSync: (() => Buffer.from(`${found}\n`)) as unknown as typeof execFileSync,
      });
      expect(detection.result._tag).toBe('DetectionError');
      if (detection.result._tag !== 'DetectionError') return;
      expect(detection.result.reason).toContain(`dsh reports ${found}.`);
      expect(detection.result.reason).toContain('DeepSeek Harness 0.4.0-rc.2 is required');
      expect(detection.result.reason).toContain('npm install -g @deepseek-ai/dsh@0.4.0-rc.2');
    }
  );

  it('returns DetectionError when the version probe fails', async () => {
    const dir = await tempDir();
    const { fakeExecSync } = await createFakeJsLauncher(dir);
    const detection = await detectDeepseekInstallation({
      execSync: fakeExecSync,
      execFileSync: (() => {
        throw new Error('probe timed out');
      }) as unknown as typeof execFileSync,
    });
    expect(detection.result._tag).toBe('DetectionError');
  });

  it('returns DetectionError for an unexpected PATH probe failure', async () => {
    const fakeExecSync = (() => {
      throw pathMissError(2, 'boom');
    }) as unknown as typeof execSync;
    const detection = await detectDeepseekInstallation({
      execSync: fakeExecSync,
      execFileSync: vi.fn() as unknown as typeof execFileSync,
    });
    expect(detection.result._tag).toBe('DetectionError');
  });
});

describe('requireDeepseekLaunch', () => {
  it('throws the install guard with a remedy when the launcher is missing', async () => {
    const fakeExecSync = (() => {
      throw pathMissError(1, '');
    }) as unknown as typeof execSync;
    await expect(
      requireDeepseekLaunch({
        execSync: fakeExecSync,
        execFileSync: vi.fn() as unknown as typeof execFileSync,
      })
    ).rejects.toThrow(
      'deepseek-sdk unavailable: no dsh launcher was found on PATH. Install DeepSeek Harness 0.4.0-rc.2 with: npm install -g @deepseek-ai/dsh@0.4.0-rc.2.'
    );
  });

  it('throws the install guard with the wrong-version remedy', async () => {
    const dir = await tempDir();
    const { fakeExecSync } = await createFakeJsLauncher(dir);
    await expect(
      requireDeepseekLaunch({
        execSync: fakeExecSync,
        execFileSync: (() => Buffer.from('0.2.0\n')) as unknown as typeof execFileSync,
      })
    ).rejects.toThrow(/deepseek-sdk unavailable: .*0\.2\.0/);
  });

  it('returns the launch info for the pinned version', async () => {
    const dir = await tempDir();
    const { realPath, fakeExecSync } = await createFakeJsLauncher(dir);
    const launch = await requireDeepseekLaunch({
      execSync: fakeExecSync,
      execFileSync: (() => Buffer.from('0.4.0-rc.2\n')) as unknown as typeof execFileSync,
    });
    expect(launch.realPath).toBe(realPath);
    expect(launch.argsPrefix).toEqual([realPath]);
  });
});

describe('Node version range', () => {
  it.each([
    ['24.22.3', true],
    ['24.22.2', false],
    ['24.10.0', false],
    ['24.23.0', true],
    ['25.0.0', false],
    ['26.13.0', false],
    ['26.13.1', true],
    ['26.14.0', true],
    ['27.0.0', true],
    ['24.22.3-rc.1', true],
    ['not-a-version', false],
  ] as const)('classifies %s as %s', (version, expected) => {
    expect(nodeSatisfiesDeclaredRange(version)).toBe(expected);
  });

  it('warns once per process with the observed and declared ranges', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    warnNodeVersionOnce('24.10.0');
    warnNodeVersionOnce('24.10.0');
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0]?.[0] ?? '');
    expect(line).toContain('24.10.0');
    expect(line).toContain(DEEPSEEK_NODE_RANGE);

    resetDeepseekNodeWarningForTests();
    warnNodeVersionOnce('24.22.3');
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('deepseekHomePath and ensureDeepseekHome', () => {
  it('builds the daemon-managed home under the machine daemon directory', () => {
    expect(deepseekHomePath('machine-1', '/home/user')).toBe(
      '/home/user/.chatroom/daemon/machine-1/deepseek-home'
    );
  });

  it('creates the home with owner-only mode', async () => {
    const dir = await tempDir();
    const home = join(dir, 'deepseek-home');
    await ensureDeepseekHome(home);
    expect((await fs.stat(home)).mode & 0o777).toBe(0o700);
  });
});

describe('deepseekLaunchArgs', () => {
  it('selects the sdk profile with and without a patch layer', () => {
    expect(deepseekLaunchArgs(undefined)).toEqual(['--profile', 'sdk']);
    expect(deepseekLaunchArgs('/tmp/deepseek-gateway.patch.yml')).toEqual([
      '--profile',
      'sdk',
      '--patch',
      '/tmp/deepseek-gateway.patch.yml',
    ]);
  });

  it('accepts multiple patch paths in order and drops undefined and empty entries', () => {
    expect(deepseekLaunchArgs('/tmp/gateway.patch.yml', '/tmp/main-room.patch.yml')).toEqual([
      '--profile',
      'sdk',
      '--patch',
      '/tmp/gateway.patch.yml',
      '--patch',
      '/tmp/main-room.patch.yml',
    ]);
    expect(deepseekLaunchArgs(undefined, '/tmp/main-room.patch.yml')).toEqual([
      '--profile',
      'sdk',
      '--patch',
      '/tmp/main-room.patch.yml',
    ]);
    expect(deepseekLaunchArgs('', undefined)).toEqual(['--profile', 'sdk']);
  });
});

describe('buildDeepseekChildEnv', () => {
  it('sets DSH_HOME, disables telemetry, removes DSH_PERMISSION_MODE, and sets gateway vars only when active', () => {
    const env = buildDeepseekChildEnv({
      baseEnv: {
        DSH_HOME: '/user/.dsh',
        DSH_PERMISSION_MODE: 'danger-full-access',
        DEEPSEEK_API_KEY: 'user-key',
        DEEPSEEK_BASE_URL: 'https://api.deepseek.example',
        CHATROOM_LOCAL_AI_GATEWAY_TOKEN: 'stale-token',
        CHATROOM_LOCAL_AI_GATEWAY_API_KEY: 'stale-key',
        CHATROOM_LOCAL_AI_GATEWAY_SESSION_ID: 'stale-session',
      },
      dshHome: '/daemon/manager/deepseek-home',
      gatewayRouting: { baseUrl: 'http://127.0.0.1:4567', token: 'current-token' },
      gatewayPatchPath: '/daemon/manager/deepseek-gateway.patch.yml',
      gatewayModelsActive: true,
      gatewaySessionId: 'session-abc',
    });

    expect(env.DSH_HOME).toBe('/daemon/manager/deepseek-home');
    expect(env.DSH_TELEMETRY_MODE).toBe('DISABLED');
    expect(env.DSH_PERMISSION_MODE).toBeUndefined();
    expect(env.CHATROOM_LOCAL_AI_GATEWAY_TOKEN).toBe('current-token');
    expect(env.CHATROOM_LOCAL_AI_GATEWAY_API_KEY).toBe('chatroom-local-ai-gateway');
    expect(env.CHATROOM_LOCAL_AI_GATEWAY_SESSION_ID).toBe('session-abc');
    expect(env.DEEPSEEK_API_KEY).toBe('user-key');
    expect(env.DEEPSEEK_BASE_URL).toBe('https://api.deepseek.example');
  });

  it('deletes gateway env vars when the gateway route is not active', () => {
    const env = buildDeepseekChildEnv({
      baseEnv: {
        CHATROOM_LOCAL_AI_GATEWAY_TOKEN: 'parent-token',
        CHATROOM_LOCAL_AI_GATEWAY_API_KEY: 'parent-key',
        CHATROOM_LOCAL_AI_GATEWAY_SESSION_ID: 'parent-session',
      },
      dshHome: '/daemon/manager/deepseek-home',
      gatewayRouting: { baseUrl: 'http://127.0.0.1:4567', token: 'current-token' },
      gatewayPatchPath: '/daemon/manager/deepseek-gateway.patch.yml',
      gatewayModelsActive: false,
      gatewaySessionId: 'ignored-session',
    });
    expect(env.CHATROOM_LOCAL_AI_GATEWAY_TOKEN).toBeUndefined();
    expect(env.CHATROOM_LOCAL_AI_GATEWAY_API_KEY).toBeUndefined();
    expect(env.CHATROOM_LOCAL_AI_GATEWAY_SESSION_ID).toBeUndefined();
    expect(env.DSH_HOME).toBe('/daemon/manager/deepseek-home');
  });

  it.each([undefined, '', '   '])(
    'throws when a gateway route is active without a non-empty session id (%j)',
    (gatewaySessionId) => {
      expect(() =>
        buildDeepseekChildEnv({
          baseEnv: {},
          dshHome: '/daemon/manager/deepseek-home',
          gatewayRouting: { baseUrl: 'http://127.0.0.1:4567', token: 'current-token' },
          gatewayPatchPath: '/daemon/manager/deepseek-gateway.patch.yml',
          gatewayModelsActive: true,
          gatewaySessionId,
        })
      ).toThrow('DeepSeek child env requires a gateway session id');
    }
  );

  it('sets the main-room permission mode to workspace-write', () => {
    expect(DEEPSEEK_MAIN_ROOM_PERMISSION_MODE).toBe('workspace-write');
  });

  it('sets an explicit permission mode over an inherited value', () => {
    const env = buildDeepseekChildEnv({
      baseEnv: { DSH_PERMISSION_MODE: 'danger-full-access' },
      dshHome: '/daemon/manager/deepseek-home',
      gatewayModelsActive: false,
      permissionMode: 'workspace-write',
    });
    expect(env.DSH_PERMISSION_MODE).toBe('workspace-write');
    expect(env.DSH_HOME).toBe('/daemon/manager/deepseek-home');
    expect(env.DSH_TELEMETRY_MODE).toBe('DISABLED');
  });

  it('rejects an empty DSH_HOME', () => {
    expect(() =>
      buildDeepseekChildEnv({ baseEnv: {}, dshHome: '   ', gatewayModelsActive: false })
    ).toThrow('DeepSeek child env requires a non-empty DSH_HOME');
  });
});
