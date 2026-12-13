import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ensureFleetDir, pidPath } from '../paths.js';
import {
  acquireFleetSingleton,
  markPreviousRunOrphans,
  stopAllAndMarkStopped,
} from './daemon-lifecycle.js';
import { FakeContainerRuntime, fakeFleetLabels } from '../runtime/fake-container-runtime.js';
import { ensureFleetId, readFleetState, updateFleetState } from '../state/state-store.js';

const IMAGE = 'chatroom-ephemeral:1.0.0';

function record(id: string, recordedState: 'running' | 'stopped' | 'orphaned') {
  return {
    id,
    type: 'docker' as const,
    image: 'chatroom-ephemeral:1.0.0',
    createdAt: '2026-01-01T00:00:00.000Z',
    recordedState,
    recordedAt: '2026-01-01T00:00:00.000Z',
    credentialId: `credential-${id}`,
  };
}

describe('daemon lifecycle', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'fleet-lifecycle-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('acquires the singleton once and reports the owner afterwards', async () => {
    const first = await acquireFleetSingleton(home);
    expect(first.acquired).toBe(true);
    expect(first.pid).toBe(process.pid);

    const second = await acquireFleetSingleton(home);
    expect(second.acquired).toBe(false);
    expect(second.pid).toBe(process.pid);
  });

  it('replaces a stale PID file', async () => {
    await ensureFleetDir(home);
    await writeFile(pidPath(home), '999999999');
    const result = await acquireFleetSingleton(home);
    expect(result.acquired).toBe(true);
  });

  it('marks only running records as orphaned', async () => {
    await updateFleetState((state) => {
      state.machines['a'] = record('a', 'running');
      state.machines['b'] = record('b', 'stopped');
      return state;
    }, home);

    const count = await markPreviousRunOrphans({
      runtime: new FakeContainerRuntime(),
      homeDir: home,
    });
    expect(count).toBe(1);
    const { state } = await readFleetState(home);
    expect(state.machines['a']?.recordedState).toBe('orphaned');
    expect(state.machines['b']?.recordedState).toBe('stopped');
  });

  it('stops every running ephemeral machine and marks every record stopped', async () => {
    await updateFleetState((state) => {
      state.machines['a'] = record('a', 'running');
      state.machines['b'] = record('b', 'running');
      return state;
    }, home);
    const fleetId = await ensureFleetId(home);

    const runtime = new FakeContainerRuntime();
    for (const id of ['a', 'b']) {
      runtime.seed({
        id,
        image: IMAGE,
        createdAt: '2026-01-01T00:00:00.000Z',
        status: 'running',
        labels: fakeFleetLabels(fleetId),
      });
    }

    const stopped = await stopAllAndMarkStopped({ runtime, homeDir: home });
    expect(stopped).toBe(2);
    expect(runtime.events.filter((event) => event === 'stop')).toHaveLength(2);
    const { state } = await readFleetState(home);
    expect(state.machines['a']?.recordedState).toBe('stopped');
    expect(state.machines['b']?.recordedState).toBe('stopped');
  });

  it('stops only containers that carry this scope fleet id', async () => {
    await updateFleetState((state) => {
      state.machines['a'] = record('a', 'running');
      return state;
    }, home);
    const fleetId = await ensureFleetId(home);

    const runtime = new FakeContainerRuntime();
    runtime.seed({
      id: 'a',
      image: IMAGE,
      createdAt: '2026-01-01T00:00:00.000Z',
      status: 'running',
      labels: fakeFleetLabels(fleetId),
    });
    runtime.seed({
      id: 'b',
      image: IMAGE,
      createdAt: '2026-01-01T00:00:00.000Z',
      status: 'running',
      labels: fakeFleetLabels('another-fleet'),
    });

    const stopped = await stopAllAndMarkStopped({ runtime, homeDir: home });

    expect(stopped).toBe(1);
    expect(runtime.machines.get('a')?.status).toBe('exited');
    expect(runtime.machines.get('b')?.status).toBe('running');
  });

  it('stops recorded machines when the runtime listing fails', async () => {
    await updateFleetState((state) => {
      state.machines['a'] = record('a', 'running');
      return state;
    }, home);
    const runtime = new FakeContainerRuntime();
    runtime.seed({
      id: 'a',
      image: IMAGE,
      createdAt: '2026-01-01T00:00:00.000Z',
      status: 'running',
      labels: fakeFleetLabels('fleet-1'),
    });
    runtime.listFleetMachines = async () => {
      throw new Error('docker down');
    };

    const warnings: string[] = [];
    const stopped = await stopAllAndMarkStopped({
      runtime,
      homeDir: home,
      warn: (message) => warnings.push(message),
    });
    expect(stopped).toBe(1);
    expect(warnings.length).toBeGreaterThan(0);
  });

  it('queues no backend write when it flips records to orphaned', async () => {
    await updateFleetState((state) => {
      state.machines['a'] = record('a', 'running');
      state.machines['b'] = record('b', 'stopped');
      return state;
    }, home);

    const queued: string[] = [];
    const count = await markPreviousRunOrphans({
      runtime: new FakeContainerRuntime(),
      homeDir: home,
      sync: {
        enqueueDelete: async (machineId) => {
          queued.push(machineId);
          return { status: 'pending' as const };
        },
      },
    });

    expect(count).toBe(1);
    expect(queued).toEqual([]);
  });

  it('queues no backend write when it marks records stopped on shutdown', async () => {
    await updateFleetState((state) => {
      state.machines['a'] = record('a', 'running');
      state.machines['b'] = record('b', 'orphaned');
      return state;
    }, home);

    const queued: string[] = [];
    await stopAllAndMarkStopped({
      runtime: new FakeContainerRuntime(),
      homeDir: home,
      sync: {
        enqueueDelete: async (machineId) => {
          queued.push(machineId);
          return { status: 'pending' as const };
        },
      },
    });

    expect(queued).toEqual([]);
  });
});
