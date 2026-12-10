import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { listFleetContainers } from './list-containers.js';
import { FakeContainerRuntime } from '../runtime/fake-container-runtime.js';
import { updateFleetState } from '../state/state-store.js';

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

describe('listFleetContainers', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'fleet-list-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('merges records with the runtime', async () => {
    await updateFleetState((state) => {
      state.containers['a'] = record('a', 'running');
      return state;
    }, home);

    const runtime = new FakeContainerRuntime();
    runtime.seed({
      id: 'a',
      image: 'chatroom-ephemeral:1.0.0',
      createdAt: '2026-01-01T00:00:01.000Z',
      status: 'running',
      labels: { 'dev.chatroom.fleet.managed': 'true', 'dev.chatroom.fleet.id': 'x' },
    });
    runtime.seed({
      id: 'orphan-1',
      image: 'chatroom-ephemeral:1.0.0',
      createdAt: '2026-01-01T00:00:02.000Z',
      status: 'exited',
      labels: { 'dev.chatroom.fleet.managed': 'true', 'dev.chatroom.fleet.id': 'x' },
    });

    const views = await listFleetContainers({ runtime, homeDir: home });
    expect(views.map((view) => [view.id, view.state])).toEqual([
      ['a', 'running'],
      ['orphan-1', 'orphaned'],
    ]);
  });

  it('keeps a recorded container whose runtime entry vanished as not-found', async () => {
    await updateFleetState((state) => {
      state.containers['a'] = record('a', 'running');
      return state;
    }, home);
    const views = await listFleetContainers({ runtime: new FakeContainerRuntime(), homeDir: home });
    expect(views).toHaveLength(1);
    expect(views[0]?.state).toBe('not-found');
  });

  it('returns recorded containers and a warning when the runtime is unreachable', async () => {
    await updateFleetState((state) => {
      state.containers['a'] = record('a', 'running');
      return state;
    }, home);
    const runtime = new FakeContainerRuntime();
    runtime.listFleetContainers = async () => {
      throw new Error('docker down');
    };
    const warnings: string[] = [];
    const views = await listFleetContainers({
      runtime,
      homeDir: home,
      warn: (message) => warnings.push(message),
    });
    expect(views).toHaveLength(1);
    expect(views[0]?.state).toBe('not-found');
    expect(warnings[0]).toContain('container runtime');
  });
});
