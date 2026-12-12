import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { legacyFleetDir } from '../paths.js';
import { retireLegacyFleet } from './retire-legacy-fleet.js';
import { FakeContainerRuntime, fakeFleetLabels } from '../runtime/fake-container-runtime.js';

const IMAGE = 'chatroom-ephemeral:1.0.0';
const LEGACY_FLEET_ID = 'legacy-fleet';

function legacyRecord(id: string) {
  return {
    id,
    type: 'docker' as const,
    image: IMAGE,
    createdAt: '2026-01-01T00:00:00.000Z',
    recordedState: 'running' as const,
    recordedAt: '2026-01-01T00:00:00.000Z',
    credentialId: `credential-${id}`,
  };
}

async function writeLegacyState(
  home: string,
  machines: Record<string, ReturnType<typeof legacyRecord>>
): Promise<void> {
  const dir = legacyFleetDir(home);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'state.json'),
    JSON.stringify({
      version: '2',
      fleetId: LEGACY_FLEET_ID,
      updatedAt: '2026-01-01T00:00:00.000Z',
      machines,
    })
  );
}

/** Write a legacy PID file with the three lines the current format uses. */
async function writeLegacyPid(home: string, pid = 4242): Promise<void> {
  const dir = legacyFleetDir(home);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'fleet.pid'), `${pid}\nMon Jan  1 00:00:00 2026\n1.0.0\n`);
}

/** A clock that advances by one poll on every sleep, so a wait is deterministic. */
function fakeClock(): { now: () => number; sleep: (ms: number) => Promise<void> } {
  let at = Date.UTC(2026, 0, 2, 3, 4, 5);
  return {
    now: () => at,
    sleep: async (ms: number): Promise<void> => {
      at += ms;
    },
  };
}

async function retiredDirs(home: string): Promise<string[]> {
  const entries = await readdir(join(home, '.chatroom'));
  return entries.filter((name) => name.startsWith('fleet-retired-'));
}

describe('retireLegacyFleet', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'fleet-retire-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('returns absent and touches nothing when the legacy root is missing', async () => {
    const runtime = new FakeContainerRuntime();

    const result = await retireLegacyFleet({ runtime, homeDir: home });

    expect(result).toBe('absent');
    expect(runtime.events).toEqual([]);
    await expect(stat(legacyFleetDir(home))).rejects.toThrow();
  });

  it('stops a running legacy container once and renames the directory', async () => {
    await writeLegacyState(home, { a: legacyRecord('a') });
    const runtime = new FakeContainerRuntime();
    runtime.seed({
      id: 'a',
      image: IMAGE,
      createdAt: '2026-01-01T00:00:00.000Z',
      status: 'running',
      labels: fakeFleetLabels(LEGACY_FLEET_ID),
    });

    const result = await retireLegacyFleet({
      runtime,
      homeDir: home,
      now: () => Date.UTC(2026, 0, 2, 3, 4, 5),
      sleep: async () => undefined,
    });

    expect(result).toBe('retired');
    expect(runtime.events.filter((event) => event === 'stop')).toHaveLength(1);
    await expect(stat(legacyFleetDir(home))).rejects.toThrow();
    const retired = await retiredDirs(home);
    expect(retired).toEqual(['fleet-retired-2026-01-02T03-04-05-000Z']);
    const preserved = await readFile(
      join(home, '.chatroom', retired[0] ?? '', 'state.json'),
      'utf8'
    );
    expect(preserved).toContain(LEGACY_FLEET_ID);
  });

  it('sends SIGTERM once and returns when the legacy daemon exits', async () => {
    await writeLegacyPid(home);
    const clock = fakeClock();
    const signals: string[] = [];
    let alive = true;

    const result = await retireLegacyFleet({
      runtime: new FakeContainerRuntime(),
      homeDir: home,
      now: clock.now,
      sleep: clock.sleep,
      daemon: {
        isAlive: () => alive,
        signal: (_record, signal) => {
          signals.push(signal);
          // The daemon exits on SIGTERM, so no escalation may happen.
          if (signal === 'SIGTERM') alive = false;
          return true;
        },
      },
    });

    expect(result).toBe('retired');
    expect(signals).toEqual(['SIGTERM']);
  });

  it('escalates to SIGKILL when the legacy daemon ignores SIGTERM', async () => {
    await writeLegacyPid(home);
    const clock = fakeClock();
    const signals: string[] = [];

    const result = await retireLegacyFleet({
      runtime: new FakeContainerRuntime(),
      homeDir: home,
      now: clock.now,
      sleep: clock.sleep,
      exitTimeoutMs: 300,
      daemon: {
        isAlive: () => true,
        signal: (_record, signal) => {
          signals.push(signal);
          return true;
        },
      },
    });

    expect(result).toBe('retired');
    expect(signals).toEqual(['SIGTERM', 'SIGKILL']);
  });

  it('never signals a PID record that does not name the legacy daemon', async () => {
    await writeLegacyPid(home);
    const signal = vi.fn();

    const result = await retireLegacyFleet({
      runtime: new FakeContainerRuntime(),
      homeDir: home,
      daemon: { isAlive: () => false, signal },
    });

    expect(result).toBe('retired');
    expect(signal).not.toHaveBeenCalled();
  });

  it('returns absent on the next call', async () => {
    await writeLegacyState(home, {});
    const runtime = new FakeContainerRuntime();
    expect(await retireLegacyFleet({ runtime, homeDir: home })).toBe('retired');

    expect(await retireLegacyFleet({ runtime, homeDir: home })).toBe('absent');
  });

  it('lets two scopes start retirement at once and renames the root once', async () => {
    await writeLegacyState(home, { a: legacyRecord('a') });
    const runtime = new FakeContainerRuntime();
    runtime.seed({
      id: 'a',
      image: IMAGE,
      createdAt: '2026-01-01T00:00:00.000Z',
      status: 'running',
      labels: fakeFleetLabels(LEGACY_FLEET_ID),
    });

    const results = await Promise.all([
      retireLegacyFleet({ runtime, homeDir: home, sleep: async () => undefined }),
      retireLegacyFleet({ runtime, homeDir: home, sleep: async () => undefined }),
    ]);

    expect(results.sort()).toEqual(['absent', 'retired']);
    expect(await retiredDirs(home)).toHaveLength(1);
    await expect(stat(legacyFleetDir(home))).rejects.toThrow();
  });

  it('renames a legacy state with no machines without a Docker call', async () => {
    await writeLegacyState(home, {});
    const runtime = new FakeContainerRuntime();

    const result = await retireLegacyFleet({ runtime, homeDir: home });

    expect(result).toBe('retired');
    expect(runtime.events).toEqual([]);
    expect(await retiredDirs(home)).toHaveLength(1);
  });

  it('warns on a Docker failure and still renames the directory', async () => {
    await writeLegacyState(home, { a: legacyRecord('a') });
    const runtime = new FakeContainerRuntime();
    runtime.listFleetMachines = async () => {
      throw new Error('docker down');
    };
    const warnings: string[] = [];

    const result = await retireLegacyFleet({
      runtime,
      homeDir: home,
      warn: (message) => warnings.push(message),
    });

    expect(result).toBe('retired');
    expect(warnings.some((message) => message.includes('Could not list'))).toBe(true);
    expect(await retiredDirs(home)).toHaveLength(1);
  });
});
