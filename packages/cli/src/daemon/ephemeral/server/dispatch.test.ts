import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getVersion } from '../../../version.js';
import { fleetImageRef } from '../image.js';
import { fleetDir, socketPath } from '../paths.js';
import { parseFleetResult } from '../protocol.js';
import { dispatch } from './dispatch.js';
import type { DaemonDeps } from '../deps.js';
import { FakeContainerRuntime, fakeFleetLabels } from '../runtime/fake-container-runtime.js';
import { updateFleetState, readFleetState } from '../state/state-store.js';

const LOCAL = 'http://127.0.0.1:3210';
const FLEET_ID = 'fleet-1';

function deps(runtime: FakeContainerRuntime, home: string, overrides: Partial<DaemonDeps> = {}) {
  return {
    runtime,
    homeDir: home,
    convexUrl: LOCAL,
    credentialClient: {
      mint: async () => ({ credential: 'crm_dispatch-token' }),
      revoke: async () => undefined,
      validateHostSession: async () => 'active' as const,
    },
    registrationProbe: { isConnected: async () => true, machineExists: async () => true },
    githubTokenReader: async () => ({ token: null, reason: 'the gh command is not installed' }),
    ...overrides,
  };
}

describe('fleet dispatch', () => {
  let home: string;
  const originalConvexUrl = process.env.CHATROOM_CONVEX_URL;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'fleet-dispatch-'));
    process.env.CHATROOM_CONVEX_URL = LOCAL;
    await updateFleetState(
      (state) => {
        state.fleetId = FLEET_ID;
        return state;
      },
      home,
      LOCAL
    );
  });

  afterEach(async () => {
    if (originalConvexUrl === undefined) {
      delete process.env.CHATROOM_CONVEX_URL;
    } else {
      process.env.CHATROOM_CONVEX_URL = originalConvexUrl;
    }
    await rm(home, { recursive: true, force: true });
  });

  it('answers status with the process pid and the recorded machine count', async () => {
    const response = await dispatch(deps(new FakeContainerRuntime(), home), {
      v: 2,
      id: 'r-1',
      op: 'status',
      args: {},
    });

    expect(response).toEqual({
      v: 2,
      id: 'r-1',
      ok: true,
      result: {
        running: true,
        pid: process.pid,
        channel: socketPath(home),
        stateDir: fleetDir(home),
        machines: 0,
      },
    });
  });

  it('creates the current fleet image when the request names none', async () => {
    const runtime = new FakeContainerRuntime();
    const response = await dispatch(deps(runtime, home), {
      v: 2,
      id: 'r-2',
      op: 'create',
      args: {},
    });

    expect(response.ok).toBe(true);
    if (!response.ok) return;
    const view = parseFleetResult('create', response.result);
    expect(view.image).toBe(fleetImageRef(getVersion()));
    expect(view.state).toBe('running');
    expect(runtime.createInputs[0]?.image).toBe(fleetImageRef(getVersion()));
    expect((await readFleetState(home)).state.machines[view.runtimeId]?.recordedState).toBe(
      'running'
    );
  });

  it('answers ping for an unknown machine with one cause and one hint', async () => {
    const response = await dispatch(deps(new FakeContainerRuntime(), home), {
      v: 2,
      id: 'r-3',
      op: 'ping',
      args: { machineId: 'missing' },
    });

    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.error.cause).toBe('unknown-machine');
    expect(response.error.hint).toContain('machine list');
  });

  it('stops every machine and asks the server to close on shutdown', async () => {
    const runtime = new FakeContainerRuntime();
    runtime.seed({
      id: 'a',
      image: fleetImageRef(getVersion()),
      createdAt: '2026-01-01T00:00:00.000Z',
      status: 'running',
      labels: fakeFleetLabels(FLEET_ID),
    });
    const requestShutdown = vi.fn();

    const response = await dispatch(deps(runtime, home, { requestShutdown }), {
      v: 2,
      id: 'r-4',
      op: 'shutdown',
      args: {},
    });

    expect(response).toEqual({ v: 2, id: 'r-4', ok: true, result: { stopped: 1 } });
    expect(requestShutdown).toHaveBeenCalledOnce();
    expect(runtime.machines.get('a')?.status).toBe('exited');
  });

  it('maps an unexpected error to docker-api-error', async () => {
    const runtime = new FakeContainerRuntime();
    runtime.inspect = async () => {
      throw new Error('boom');
    };

    const response = await dispatch(deps(runtime, home), {
      v: 2,
      id: 'r-5',
      op: 'ping',
      args: { machineId: 'a' },
    });

    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.error.cause).toBe('docker-api-error');
  });
});
