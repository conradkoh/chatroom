import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  _resetMachineConfigSaveChainForTests,
  ensureMachineRegistered,
  getMachineId,
  loadMachineConfig,
  rotateMachineIdentity,
  saveMachineConfig,
} from './storage.js';
import type { MachineConfig } from './types.js';
import { MACHINE_CONFIG_VERSION } from './types.js';

const USER_DIR_ENV = ['HO', 'ME'].join('');

vi.mock('../convex/client.js', () => ({
  getConvexUrl: vi.fn(() => 'https://unit-test.convex.cloud'),
}));

vi.mock('./detection.js', () => ({
  detectAvailableHarnesses: vi.fn(() => Promise.resolve([])),
  detectHarnessVersions: vi.fn(() => Promise.resolve({})),
}));

describe('ensureMachineRegistered', () => {
  let testHome: string;

  beforeEach(() => {
    testHome = join(
      tmpdir(),
      `chatroom-storage-${Date.now()}-${Math.random().toString(36).slice(2)}`
    );
    mkdirSync(testHome, { recursive: true });
    vi.stubEnv(USER_DIR_ENV, testHome);
  });

  afterEach(() => {
    rmSync(testHome, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  it('throws when no local config exists and allowCreate is not set', async () => {
    await expect(ensureMachineRegistered()).rejects.toThrow(/Machine not registered for endpoint/);
    await expect(ensureMachineRegistered({})).rejects.toThrow(/chatroom machine daemon start/);
  });

  it('mints identity when allowCreate is true', async () => {
    const info = await ensureMachineRegistered({ allowCreate: true });
    expect(info.machineId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    );
    expect(await ensureMachineRegistered()).toEqual(
      expect.objectContaining({ machineId: info.machineId })
    );
  });

  it('refreshes harness metadata when config already exists (default allowCreate)', async () => {
    const chatroomDir = join(testHome, '.chatroom');
    mkdirSync(chatroomDir, { recursive: true });
    const machineId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    writeFileSync(
      join(chatroomDir, 'machine.json'),
      JSON.stringify(
        {
          version: MACHINE_CONFIG_VERSION,
          machines: {
            'https://unit-test.convex.cloud': {
              machineId,
              hostname: 'test-host',
              os: 'darwin',
              registeredAt: '2020-01-01T00:00:00.000Z',
              lastSyncedAt: '2020-01-01T00:00:00.000Z',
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

    const info = await ensureMachineRegistered();
    expect(info.machineId).toBe(machineId);
    expect(Array.isArray(info.availableHarnesses)).toBe(true);
  });
});

describe('saveMachineConfig concurrency', () => {
  let testHome: string;

  beforeEach(() => {
    testHome = join(
      tmpdir(),
      `chatroom-storage-concurrent-${Date.now()}-${Math.random().toString(36).slice(2)}`
    );
    mkdirSync(testHome, { recursive: true });
    vi.stubEnv(USER_DIR_ENV, testHome);
  });

  afterEach(async () => {
    await _resetMachineConfigSaveChainForTests();
    rmSync(testHome, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  it('concurrent saveMachineConfig calls do not throw ENOENT on rename', async () => {
    const info = await ensureMachineRegistered({ allowCreate: true });
    const updates = Array.from({ length: 10 }, (_, i) =>
      saveMachineConfig({
        ...info,
        lastSyncedAt: new Date(Date.now() + i).toISOString(),
        availableHarnesses: info.availableHarnesses,
        harnessVersions: info.harnessVersions,
      } as MachineConfig)
    );
    await expect(Promise.all(updates)).resolves.toBeDefined();
    const final = await loadMachineConfig();
    expect(final?.machineId).toBe(info.machineId);
  });
});

describe('getMachineId', () => {
  let testHome: string;

  beforeEach(() => {
    testHome = join(tmpdir(), `chatroom-mid-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(testHome, { recursive: true });
    vi.stubEnv(USER_DIR_ENV, testHome);
  });

  afterEach(() => {
    rmSync(testHome, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  it('returns null when not registered (does not create config)', async () => {
    await expect(getMachineId()).resolves.toBeNull();
  });
});

describe('rotateMachineIdentity', () => {
  let testHome: string;

  const CURRENT_URL = 'https://unit-test.convex.cloud';
  const OTHER_URL = 'https://other.convex.cloud';
  const OLD_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const OTHER_ID = '11111111-2222-3333-4444-555555555555';

  beforeEach(() => {
    testHome = join(
      tmpdir(),
      `chatroom-rotate-${Date.now()}-${Math.random().toString(36).slice(2)}`
    );
    mkdirSync(join(testHome, '.chatroom'), { recursive: true });
    vi.stubEnv(USER_DIR_ENV, testHome);
  });

  afterEach(async () => {
    await _resetMachineConfigSaveChainForTests();
    rmSync(testHome, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  function writeTwoEntries(): void {
    writeFileSync(
      join(testHome, '.chatroom', 'machine.json'),
      JSON.stringify(
        {
          version: MACHINE_CONFIG_VERSION,
          machines: {
            [CURRENT_URL]: {
              machineId: OLD_ID,
              hostname: 'test-host',
              os: 'darwin',
              registeredAt: '2020-01-01T00:00:00.000Z',
              lastSyncedAt: '2020-01-01T00:00:00.000Z',
              availableHarnesses: [],
              harnessVersions: {},
            },
            [OTHER_URL]: {
              machineId: OTHER_ID,
              hostname: 'other-host',
              os: 'linux',
              registeredAt: '2020-02-02T00:00:00.000Z',
              lastSyncedAt: '2020-02-02T00:00:00.000Z',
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

  it('creates a new id for the current URL only and keeps hostname and OS', async () => {
    writeTwoEntries();

    const { previous, next } = await rotateMachineIdentity();

    expect(previous.machineId).toBe(OLD_ID);
    expect(next.machineId).not.toBe(OLD_ID);
    expect(next.machineId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    );
    expect(next.hostname).toBe('test-host');
    expect(next.os).toBe('darwin');
    expect(next.registeredAt).not.toBe(previous.registeredAt);
    expect(next.lastSyncedAt).toBe(next.registeredAt);

    const file = JSON.parse(readFileSync(join(testHome, '.chatroom', 'machine.json'), 'utf-8')) as {
      machines: Record<string, { machineId: string; hostname: string; os: string }>;
    };
    expect(file.machines[CURRENT_URL]?.machineId).toBe(next.machineId);
    expect(file.machines[OTHER_URL]).toEqual(
      expect.objectContaining({ machineId: OTHER_ID, hostname: 'other-host', os: 'linux' })
    );
  });

  it('leaves machine-scoped state directories for the old id untouched', async () => {
    writeTwoEntries();
    const chatroomDir = join(testHome, '.chatroom');
    mkdirSync(join(chatroomDir, 'machines', 'state'), { recursive: true });
    mkdirSync(join(chatroomDir, 'sync-state', OLD_ID), { recursive: true });
    mkdirSync(join(chatroomDir, 'daemon', OLD_ID), { recursive: true });
    writeFileSync(join(chatroomDir, 'machines', 'state', `${OLD_ID}.json`), '{}', 'utf-8');
    writeFileSync(join(chatroomDir, 'sync-state', OLD_ID, 'marker'), 'keep', 'utf-8');
    writeFileSync(join(chatroomDir, 'daemon', OLD_ID, 'marker'), 'keep', 'utf-8');

    await rotateMachineIdentity();

    expect(existsSync(join(chatroomDir, 'machines', 'state', `${OLD_ID}.json`))).toBe(true);
    expect(existsSync(join(chatroomDir, 'sync-state', OLD_ID, 'marker'))).toBe(true);
    expect(existsSync(join(chatroomDir, 'daemon', OLD_ID, 'marker'))).toBe(true);
  });

  it('throws when the current URL has no identity', async () => {
    await expect(rotateMachineIdentity()).rejects.toThrow(/Machine not registered for endpoint/);
  });
});
