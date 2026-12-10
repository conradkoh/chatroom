import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getVersion } from '../../../version.js';
import { fleetImageRef } from '../image.js';
import { fleetDir, socketPath } from '../paths.js';
import { parseFleetResult } from '../protocol.js';
import { dispatch } from './dispatch.js';
import { FakeContainerRuntime } from '../runtime/fake-container-runtime.js';
import { readFleetState } from '../state/state-store.js';

describe('fleet dispatch', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'fleet-dispatch-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('answers status with the process pid and the recorded container count', async () => {
    const response = await dispatch(
      { runtime: new FakeContainerRuntime(), homeDir: home },
      { v: 1, id: 'r-1', op: 'status', args: {} }
    );

    expect(response).toEqual({
      v: 1,
      id: 'r-1',
      ok: true,
      result: {
        running: true,
        pid: process.pid,
        channel: socketPath(home),
        stateDir: fleetDir(home),
        containers: 0,
      },
    });
  });

  it('creates the current fleet image when the request names none', async () => {
    const runtime = new FakeContainerRuntime();
    const response = await dispatch(
      { runtime, homeDir: home },
      { v: 1, id: 'r-2', op: 'create', args: {} }
    );

    expect(response.ok).toBe(true);
    if (!response.ok) return;
    const view = parseFleetResult('create', response.result);
    expect(view.image).toBe(fleetImageRef(getVersion()));
    expect(view.state).toBe('running');
    expect(runtime.createInputs[0]?.image).toBe(fleetImageRef(getVersion()));
    expect((await readFleetState(home)).state.containers[view.id]?.recordedState).toBe('running');
  });

  it('answers ping for an unknown container with one cause and one hint', async () => {
    const response = await dispatch(
      { runtime: new FakeContainerRuntime(), homeDir: home },
      { v: 1, id: 'r-3', op: 'ping', args: { containerId: 'missing' } }
    );

    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.error.cause).toBe('unknown-container');
    expect(response.error.hint).toContain('container list');
  });

  it('stops every container and asks the server to close on shutdown', async () => {
    const runtime = new FakeContainerRuntime();
    runtime.seed({
      id: 'a',
      image: fleetImageRef(getVersion()),
      createdAt: '2026-01-01T00:00:00.000Z',
      status: 'running',
      labels: { 'dev.chatroom.fleet.managed': 'true', 'dev.chatroom.fleet.id': 'fleet-1' },
    });
    const requestShutdown = vi.fn();

    const response = await dispatch(
      { runtime, homeDir: home, requestShutdown },
      { v: 1, id: 'r-4', op: 'shutdown', args: {} }
    );

    expect(response).toEqual({ v: 1, id: 'r-4', ok: true, result: { stopped: 1 } });
    expect(requestShutdown).toHaveBeenCalledOnce();
    expect(runtime.containers.get('a')?.status).toBe('exited');
  });

  it('maps an unexpected error to docker-api-error', async () => {
    const runtime = new FakeContainerRuntime();
    runtime.inspect = async () => {
      throw new Error('boom');
    };

    const response = await dispatch(
      { runtime, homeDir: home },
      { v: 1, id: 'r-5', op: 'ping', args: { containerId: 'a' } }
    );

    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.error.cause).toBe('docker-api-error');
  });
});
