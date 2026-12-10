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
import { FakeContainerRuntime } from '../runtime/fake-container-runtime.js';
import { readFleetState, updateFleetState } from '../state/state-store.js';

const FLEET_LABELS = { 'dev.chatroom.fleet.managed': 'true', 'dev.chatroom.fleet.id': 'fleet-1' };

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

    const runtime = new FakeContainerRuntime();
    for (const id of ['a', 'b']) {
      runtime.seed({
        id,
        image: 'chatroom-ephemeral:1.0.0',
        createdAt: '2026-01-01T00:00:00.000Z',
        status: 'running',
        labels: FLEET_LABELS,
      });
    }

    const stopped = await stopAllAndMarkStopped({ runtime, homeDir: home });
    expect(stopped).toBe(2);
    expect(runtime.events.filter((event) => event === 'stop')).toHaveLength(2);
    const { state } = await readFleetState(home);
    expect(state.machines['a']?.recordedState).toBe('stopped');
    expect(state.machines['b']?.recordedState).toBe('stopped');
  });

  it('stops recorded machines when the runtime listing fails', async () => {
    await updateFleetState((state) => {
      state.machines['a'] = record('a', 'running');
      return state;
    }, home);
    const runtime = new FakeContainerRuntime();
    runtime.seed({
      id: 'a',
      image: 'chatroom-ephemeral:1.0.0',
      createdAt: '2026-01-01T00:00:00.000Z',
      status: 'running',
      labels: FLEET_LABELS,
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

  it('queues the orphaned state for every record it flips', async () => {
    await updateFleetState((state) => {
      state.machines['a'] = record('a', 'running');
      state.machines['b'] = record('b', 'stopped');
      return state;
    }, home);

    const upserts: { machineId: string; fleetState: string }[] = [];
    const count = await markPreviousRunOrphans({
      runtime: new FakeContainerRuntime(),
      homeDir: home,
      sync: {
        enqueueUpsert: async (machineId, payload) => {
          upserts.push({ machineId, fleetState: payload.fleetState });
        },
        enqueueDelete: async () => ({ status: 'pending' as const }),
      },
    });

    expect(count).toBe(1);
    expect(upserts).toEqual([{ machineId: 'a', fleetState: 'stopped' }]);
  });

  it('queues the stopped state for every record on shutdown', async () => {
    await updateFleetState((state) => {
      state.machines['a'] = record('a', 'running');
      state.machines['b'] = record('b', 'orphaned');
      return state;
    }, home);

    const upserts: { machineId: string; fleetState: string }[] = [];
    await stopAllAndMarkStopped({
      runtime: new FakeContainerRuntime(),
      homeDir: home,
      sync: {
        enqueueUpsert: async (machineId, payload) => {
          upserts.push({ machineId, fleetState: payload.fleetState });
        },
        enqueueDelete: async () => ({ status: 'pending' as const }),
      },
    });

    expect(upserts).toEqual([
      { machineId: 'a', fleetState: 'stopped' },
      { machineId: 'b', fleetState: 'stopped' },
    ]);
  });
});
