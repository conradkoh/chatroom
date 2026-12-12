import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { deriveStoppedCount, stopFleetDaemon } from './daemon-stop.js';
import { ensureFleetDir, pidPath, socketPath } from '../../daemon/ephemeral/paths.js';
import {
  FakeContainerRuntime,
  fakeFleetLabels,
} from '../../daemon/ephemeral/runtime/fake-container-runtime.js';
import { ensureFleetId, updateFleetState } from '../../daemon/ephemeral/state/state-store.js';

const IMAGE = 'chatroom-ephemeral:1.0.0';

function record(id: string, recordedState: 'running' | 'stopped') {
  return {
    id,
    type: 'docker' as const,
    image: IMAGE,
    createdAt: '2026-01-01T00:00:00.000Z',
    recordedState,
    recordedAt: '2026-01-01T00:00:00.000Z',
    credentialId: `credential-${id}`,
  };
}

async function seedRecords(home: string, ids: string[]): Promise<void> {
  await updateFleetState((state) => {
    for (const id of ids) state.machines[id] = record(id, 'running');
    return state;
  }, home);
}

async function markAllStopped(home: string): Promise<void> {
  await updateFleetState((state) => {
    for (const entry of Object.values(state.machines)) {
      entry.recordedState = 'stopped';
      entry.recordedAt = new Date().toISOString();
    }
    return state;
  }, home);
}

describe('deriveStoppedCount', () => {
  it.each([
    {
      label: 'uses the channel answer',
      channelStopped: 3,
      stoppedBefore: 1,
      stoppedAfter: 9,
      escalatedToKill: false,
      expected: 3,
    },
    {
      label: 'counts the records stopped after a graceful exit',
      channelStopped: null,
      stoppedBefore: 1,
      stoppedAfter: 4,
      escalatedToKill: false,
      expected: 3,
    },
    {
      label: 'uses the local stop count after a hard kill',
      channelStopped: null,
      stoppedBefore: 1,
      stoppedAfter: 2,
      escalatedToKill: true,
      expected: 2,
    },
    {
      label: 'clamps a shrinking record count to zero',
      channelStopped: null,
      stoppedBefore: 5,
      stoppedAfter: 4,
      escalatedToKill: false,
      expected: 0,
    },
  ])('$label', ({ channelStopped, stoppedBefore, stoppedAfter, escalatedToKill, expected }) => {
    expect(deriveStoppedCount(channelStopped, stoppedBefore, stoppedAfter, escalatedToKill)).toBe(
      expected
    );
  });
});

describe('stopFleetDaemon', () => {
  let home: string;
  let exitSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'fleet-stop-'));
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('process.exit must not run inside the stop core');
    }) as never);
  });

  afterEach(async () => {
    exitSpy.mockRestore();
    await rm(home, { recursive: true, force: true });
  });

  it('reports the channel count and sends no signal', async () => {
    await seedRecords(home, ['a', 'b']);
    const signal = vi.fn();

    const result = await stopFleetDaemon({
      homeDir: home,
      isAlive: () => true,
      signal,
      waitForExit: async () => true,
      shutdown: async () => 2,
    });

    expect(signal).not.toHaveBeenCalled();
    expect(result).toEqual({ wasRunning: true, stopped: 2 });
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('skips the signal and file cleanup when a successor appears during shutdown', async () => {
    await ensureFleetDir(home);
    await writeFile(pidPath(home), '1\n');
    await writeFile(socketPath(home), '');
    let successor = false;
    const signal = vi.fn();
    const waitForExit = vi.fn(async () => true);

    const result = await stopFleetDaemon({
      homeDir: home,
      isAlive: () => true,
      signal,
      waitForExit,
      shutdown: async () => {
        successor = true;
        return null;
      },
      hasSuccessor: () => successor,
    });

    expect(signal).not.toHaveBeenCalled();
    expect(waitForExit).not.toHaveBeenCalled();
    expect(result).toEqual({ wasRunning: true, stopped: 0 });
    expect((await stat(pidPath(home))).isFile()).toBe(true);
    expect((await stat(socketPath(home))).isFile()).toBe(true);
  });

  it('does not signal SIGKILL after a successor appears while waiting for exit', async () => {
    await seedRecords(home, ['a']);
    let successor = false;
    const signal = vi.fn();

    const result = await stopFleetDaemon({
      homeDir: home,
      isAlive: () => true,
      signal,
      waitForExit: async () => {
        successor = true;
        return false;
      },
      shutdown: async () => null,
      hasSuccessor: () => successor,
    });

    expect(signal.mock.calls).toEqual([['SIGTERM']]);
    expect(result).toEqual({ wasRunning: true, stopped: 0 });
  });

  it('counts the records the daemon marked stopped after SIGTERM', async () => {
    await seedRecords(home, ['a', 'b']);
    const signal = vi.fn();

    const result = await stopFleetDaemon({
      homeDir: home,
      isAlive: () => true,
      signal,
      waitForExit: async () => {
        await markAllStopped(home);
        return true;
      },
      shutdown: async () => null,
    });

    expect(signal.mock.calls).toEqual([['SIGTERM']]);
    expect(result).toEqual({ wasRunning: true, stopped: 2 });
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('stops the scoped machines locally and reports that count after a hard kill', async () => {
    await seedRecords(home, ['a']);
    const fleetId = await ensureFleetId(home);
    const runtime = new FakeContainerRuntime();
    runtime.seed({
      id: 'a',
      image: IMAGE,
      createdAt: '2026-01-01T00:00:00.000Z',
      status: 'running',
      labels: fakeFleetLabels(fleetId),
    });
    const signal = vi.fn();
    let waits = 0;

    const result = await stopFleetDaemon({
      homeDir: home,
      runtime,
      isAlive: () => true,
      signal,
      waitForExit: async () => {
        waits += 1;
        return waits > 1;
      },
      shutdown: async () => null,
    });

    expect(signal.mock.calls).toEqual([['SIGTERM'], ['SIGKILL']]);
    expect(runtime.events).toContain('stop');
    expect(result).toEqual({ wasRunning: true, stopped: 1 });
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('leaves another fleet id untouched after a hard kill', async () => {
    await seedRecords(home, ['a']);
    const fleetId = await ensureFleetId(home);
    const runtime = new FakeContainerRuntime();
    for (const [id, owner] of [
      ['a', fleetId],
      ['b', 'another-fleet'],
    ] as const) {
      runtime.seed({
        id,
        image: IMAGE,
        createdAt: '2026-01-01T00:00:00.000Z',
        status: 'running',
        labels: fakeFleetLabels(owner),
      });
    }
    let waits = 0;

    await stopFleetDaemon({
      homeDir: home,
      runtime,
      isAlive: () => true,
      signal: vi.fn(),
      waitForExit: async () => {
        waits += 1;
        return waits > 1;
      },
      shutdown: async () => null,
    });

    expect(runtime.machines.get('a')?.status).toBe('exited');
    expect(runtime.machines.get('b')?.status).toBe('running');
  });

  it('removes the PID and socket files when no daemon is alive', async () => {
    await ensureFleetDir(home);
    await writeFile(pidPath(home), '1\n');
    await writeFile(socketPath(home), '');

    const result = await stopFleetDaemon({ homeDir: home, isAlive: () => false });

    await expect(stat(pidPath(home))).rejects.toThrow();
    await expect(stat(socketPath(home))).rejects.toThrow();
    expect(result).toEqual({ wasRunning: false, stopped: 0 });
    expect(exitSpy).not.toHaveBeenCalled();
  });
});
