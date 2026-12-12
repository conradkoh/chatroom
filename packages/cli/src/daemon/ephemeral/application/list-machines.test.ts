import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { listFleetMachines } from './list-machines.js';
import { FakeContainerRuntime, fakeFleetLabels } from '../runtime/fake-container-runtime.js';
import { updateFleetState } from '../state/state-store.js';

const FLEET_ID = 'fleet-1';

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

describe('listFleetMachines', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'fleet-list-'));
    await updateFleetState((state) => {
      state.fleetId = FLEET_ID;
      return state;
    }, home);
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('merges records with the runtime', async () => {
    await updateFleetState((state) => {
      state.machines['a'] = record('a', 'running');
      return state;
    }, home);

    const runtime = new FakeContainerRuntime();
    runtime.seed({
      id: 'a',
      image: 'chatroom-ephemeral:1.0.0',
      createdAt: '2026-01-01T00:00:01.000Z',
      status: 'running',
      labels: fakeFleetLabels(FLEET_ID),
    });
    runtime.seed({
      id: 'orphan-1',
      image: 'chatroom-ephemeral:1.0.0',
      createdAt: '2026-01-01T00:00:02.000Z',
      status: 'exited',
      labels: fakeFleetLabels(FLEET_ID),
    });

    const views = await listFleetMachines({ runtime, homeDir: home });
    expect(views.map((view) => [view.runtimeId, view.state])).toEqual([
      ['a', 'running'],
      ['orphan-1', 'orphaned'],
    ]);
  });

  it('keeps a recorded machine whose runtime entry vanished as not-found', async () => {
    await updateFleetState((state) => {
      state.machines['a'] = record('a', 'running');
      return state;
    }, home);
    const views = await listFleetMachines({ runtime: new FakeContainerRuntime(), homeDir: home });
    expect(views).toHaveLength(1);
    expect(views[0]?.state).toBe('not-found');
  });

  it('returns recorded machines and a warning when the runtime is unreachable', async () => {
    await updateFleetState((state) => {
      state.machines['a'] = record('a', 'running');
      return state;
    }, home);
    const runtime = new FakeContainerRuntime();
    runtime.listFleetMachines = async () => {
      throw new Error('docker down');
    };
    const warnings: string[] = [];
    const views = await listFleetMachines({
      runtime,
      homeDir: home,
      warn: (message) => warnings.push(message),
    });
    expect(views).toHaveLength(1);
    expect(views[0]?.state).toBe('not-found');
    expect(warnings[0]).toContain('Docker runtime');
  });

  it('does not show a runtime machine from another fleet id', async () => {
    const runtime = new FakeContainerRuntime();
    runtime.seed({
      id: 'other',
      image: 'chatroom-ephemeral:1.0.0',
      createdAt: '2026-01-01T00:00:03.000Z',
      status: 'running',
      labels: fakeFleetLabels('another-fleet'),
    });

    const views = await listFleetMachines({ runtime, homeDir: home });
    expect(views).toEqual([]);
  });
});
