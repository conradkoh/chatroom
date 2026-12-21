import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { HostDeps } from '../deps.js';
import { workspacesDir } from '../paths.js';
import type { ClaimedDelete, DeleteRequestClient } from './delete-request-client.js';
import { executeDeleteRequest } from './execute-delete-request.js';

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

describe('executeDeleteRequest', () => {
  let home: string;
  let deps: HostDeps;
  let client: RecordingClient;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'delete-request-'));
    client = new RecordingClient();
    deps = { homeDir: home, convexUrl: BACKEND };
    const root = workspacesDir(home, BACKEND);
    for (const name of ['chatroom-1', 'project-chatroom-1', 'project-chatroom-2']) {
      const dir = join(root, name);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'file.txt'), 'copied\n');
    }
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('removes the prefixed and legacy folders and leaves other chatrooms', async () => {
    await executeDeleteRequest({
      claimed: { chatroomId: CHATROOM_ID, attemptCount: 1 },
      deps,
      client,
    });

    const root = workspacesDir(home, BACKEND);
    await expect(stat(join(root, 'chatroom-1'))).rejects.toBeTruthy();
    await expect(stat(join(root, 'project-chatroom-1'))).rejects.toBeTruthy();
    expect(await stat(join(root, 'project-chatroom-2'))).toBeTruthy();
    expect(client.acknowledged).toEqual([CHATROOM_ID]);
    expect(client.failures).toEqual([]);
  });

  it('treats a missing workspaces root as already gone and still acknowledges', async () => {
    await rm(workspacesDir(home, BACKEND), { recursive: true, force: true });
    await executeDeleteRequest({
      claimed: { chatroomId: CHATROOM_ID, attemptCount: 1 },
      deps,
      client,
    });

    expect(client.acknowledged).toEqual([CHATROOM_ID]);
    expect(client.failures).toEqual([]);
  });

  it('acknowledges even when acknowledge creates no work and warns on a failed acknowledgement', async () => {
    const failingClient = new RecordingClient();
    failingClient.acknowledge = async () => {
      throw new Error('backend offline');
    };
    const warnings: string[] = [];
    await executeDeleteRequest({
      claimed: { chatroomId: CHATROOM_ID, attemptCount: 2 },
      deps,
      client: failingClient,
      warn: (message) => warnings.push(message),
    });
    expect(warnings.some((warning) => warning.includes('Could not acknowledge the delete'))).toBe(
      true
    );
  });
});
