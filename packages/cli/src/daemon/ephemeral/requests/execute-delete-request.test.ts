import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { BaseDeps } from '../deps.js';
import { workspaceDirForChatroom } from '../paths.js';
import type { ClaimedDelete, DeleteRequestClient } from './delete-request-client.js';
import { executeDeleteRequest } from './execute-delete-request.js';
import { FleetCauseError } from '../runtime/errors.js';
import { FakeContainerRuntime, fakeFleetLabels } from '../runtime/fake-container-runtime.js';
import { updateFleetState } from '../state/state-store.js';

const IMAGE = 'chatroom-ephemeral:1.0.0';
const FLEET_ID = 'fleet-1';
const BACKEND = 'http://127.0.0.1:3210';
const CHATROOM_ID = 'chatroom-1' as ClaimedDelete['chatroomId'];

class RecordingClient implements DeleteRequestClient {
  readonly acknowledged: string[] = [];
  readonly failures: { chatroomId: string; reason: string }[] = [];

  async claimNext(): Promise<ClaimedDelete | null> {
    return null;
  }

  async acknowledge(input: { chatroomId: string }): Promise<void> {
    this.acknowledged.push(input.chatroomId);
  }

  async fail(input: { chatroomId: string; reason: string }): Promise<void> {
    this.failures.push(input);
  }
}

/** A runtime that fails every container removal. */
class FailingRemoveRuntime extends FakeContainerRuntime {
  async remove(): Promise<void> {
    throw new FleetCauseError('docker-api-error', 'Docker refused the remove');
  }
}

function container(id: string) {
  return {
    id,
    image: IMAGE,
    createdAt: '2026-01-01T00:00:00.000Z',
    status: 'running' as const,
    labels: fakeFleetLabels(FLEET_ID),
  };
}

async function seedRecord(home: string, id: string): Promise<void> {
  await updateFleetState(
    (state) => {
      state.machines[id] = {
        id,
        type: 'docker',
        image: IMAGE,
        createdAt: '2026-01-01T00:00:00.000Z',
        recordedState: 'running',
        recordedAt: '2026-01-01T00:00:00.000Z',
        credentialId: 'cred-a',
        ephemeralChatroomId: 'chatroom-1',
      };
      return state;
    },
    home,
    BACKEND
  );
}

describe('executeDeleteRequest', () => {
  let home: string;
  let deps: BaseDeps;
  let client: RecordingClient;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'delete-request-'));
    await updateFleetState(
      (state) => {
        state.fleetId = FLEET_ID;
        return state;
      },
      home,
      BACKEND
    );
    client = new RecordingClient();
    deps = { runtime: new FakeContainerRuntime(), homeDir: home, convexUrl: BACKEND };
    const dir = workspaceDirForChatroom('chatroom-1', home, BACKEND);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'file.txt'), 'copied\n');
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('removes the container and temp folder before acknowledging', async () => {
    const runtime = new FakeContainerRuntime();
    runtime.seed(container('machine-1'));
    await seedRecord(home, 'machine-1');
    deps = { runtime, homeDir: home, convexUrl: BACKEND };

    await executeDeleteRequest({
      claimed: { chatroomId: CHATROOM_ID, machineId: 'machine-1', attemptCount: 1 },
      deps,
      client,
    });

    expect(runtime.machines.size).toBe(0);
    await expect(stat(workspaceDirForChatroom('chatroom-1', home, BACKEND))).rejects.toBeTruthy();
    expect(client.acknowledged).toEqual([CHATROOM_ID]);
    expect(client.failures).toEqual([]);
  });

  it('treats an unknown machine as already gone and still acknowledges', async () => {
    await executeDeleteRequest({
      claimed: { chatroomId: CHATROOM_ID, machineId: 'missing-machine', attemptCount: 1 },
      deps,
      client,
    });

    expect(client.acknowledged).toEqual([CHATROOM_ID]);
    expect(client.failures).toEqual([]);
  });

  it('removes the temp folder even when no machine was recorded', async () => {
    await executeDeleteRequest({
      claimed: { chatroomId: CHATROOM_ID, attemptCount: 1 },
      deps,
      client,
    });

    await expect(stat(workspaceDirForChatroom('chatroom-1', home, BACKEND))).rejects.toBeTruthy();
    expect(client.acknowledged).toEqual([CHATROOM_ID]);
  });

  it('records a host failure and does not acknowledge', async () => {
    const runtime = new FailingRemoveRuntime();
    runtime.seed(container('machine-1'));
    await seedRecord(home, 'machine-1');
    deps = { runtime, homeDir: home, convexUrl: BACKEND };

    await executeDeleteRequest({
      claimed: { chatroomId: CHATROOM_ID, machineId: 'machine-1', attemptCount: 1 },
      deps,
      client,
    });

    expect(client.acknowledged).toEqual([]);
    expect(client.failures).toEqual([
      { chatroomId: CHATROOM_ID, reason: 'Docker refused the remove' },
    ]);
  });
});
