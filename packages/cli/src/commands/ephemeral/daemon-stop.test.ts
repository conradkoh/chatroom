import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { deriveStoppedCount, fleetDaemonStop } from './daemon-stop.js';
import { ensureFleetDir, pidPath, socketPath } from '../../daemon/ephemeral/paths.js';
import { FakeContainerRuntime } from '../../daemon/ephemeral/runtime/fake-container-runtime.js';
import { updateFleetState } from '../../daemon/ephemeral/state/state-store.js';

const IMAGE = 'chatroom-ephemeral:1.0.0';
const FLEET_LABELS = { 'dev.chatroom.fleet.managed': 'true', 'dev.chatroom.fleet.id': 'fleet-1' };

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

describe('fleetDaemonStop', () => {
  let home: string;
  let lines: string[];
  let logSpy: { mockRestore: () => void };

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'fleet-stop-'));
    lines = [];
    logSpy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    });
  });

  afterEach(async () => {
    logSpy.mockRestore();
    await rm(home, { recursive: true, force: true });
  });

  it('reports the channel count and sends no signal', async () => {
    await seedRecords(home, ['a', 'b']);
    const signal = vi.fn();

    await fleetDaemonStop({
      homeDir: home,
      isAlive: () => true,
      signal,
      waitForExit: async () => true,
      shutdown: async () => 2,
    });

    expect(signal).not.toHaveBeenCalled();
    expect(lines.join('\n')).toContain('(2 machines stopped)');
  });

  it('counts the records the daemon marked stopped after SIGTERM', async () => {
    await seedRecords(home, ['a', 'b']);
    const signal = vi.fn();

    await fleetDaemonStop({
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
    expect(lines.join('\n')).toContain('(2 machines stopped)');
  });

  it('stops the machines locally and reports that count after a hard kill', async () => {
    await seedRecords(home, ['a']);
    const runtime = new FakeContainerRuntime();
    runtime.seed({
      id: 'a',
      image: IMAGE,
      createdAt: '2026-01-01T00:00:00.000Z',
      status: 'running',
      labels: FLEET_LABELS,
    });
    const signal = vi.fn();
    let waits = 0;

    await fleetDaemonStop({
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
    expect(lines.join('\n')).toContain('(1 machines stopped)');
  });

  it('removes the PID and socket files when no daemon is alive', async () => {
    await ensureFleetDir(home);
    await writeFile(pidPath(home), '1\n');
    await writeFile(socketPath(home), '');

    await fleetDaemonStop({ homeDir: home, isAlive: () => false });

    await expect(stat(pidPath(home))).rejects.toThrow();
    await expect(stat(socketPath(home))).rejects.toThrow();
    expect(lines.join('\n')).toContain('not running');
  });
});
