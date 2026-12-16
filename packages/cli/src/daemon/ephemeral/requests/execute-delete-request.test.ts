import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { HostDeps } from '../deps.js';
import { workspaceDirForChatroom } from '../paths.js';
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
    const dir = workspaceDirForChatroom('chatroom-1', home, BACKEND);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'file.txt'), 'copied\n');
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('removes the copied folder before acknowledging', async () => {
    await executeDeleteRequest({
      claimed: { chatroomId: CHATROOM_ID, attemptCount: 1 },
      deps,
      client,
    });

    await expect(stat(workspaceDirForChatroom('chatroom-1', home, BACKEND))).rejects.toBeTruthy();
    expect(client.acknowledged).toEqual([CHATROOM_ID]);
    expect(client.failures).toEqual([]);
  });

  it('treats a missing folder as already gone and still acknowledges', async () => {
    await rm(workspaceDirForChatroom('chatroom-1', home, BACKEND), {
      recursive: true,
      force: true,
    });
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
