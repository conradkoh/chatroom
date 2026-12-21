import type { ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Id } from '../../api.js';
import { acquireFleetSingleton } from './application/daemon-lifecycle.js';
import { fleetDir, workspaceDirForChatroom } from './paths.js';
import { executeStartRequest } from './requests/execute-start-request.js';
import type {
  EphemeralStartRequestId,
  StartRequestClient,
} from './requests/start-request-client.js';
import { ensureHostId } from './state/state-store.js';
import { startFleetDaemon } from '../../commands/ephemeral/daemon-start.js';

const SCOPE = 'http://127.0.0.1:3210';
const REQUEST_ID = 'request-1' as unknown as EphemeralStartRequestId;
const CHATROOM_ID = 'chatroom-1' as Id<'chatroom_rooms'>;
const PARENT_ID = 'parent-1' as Id<'chatroom_rooms'>;

function fakeChild(pid: number): ChildProcess {
  return { pid, unref: vi.fn(), kill: vi.fn() } as unknown as ChildProcess;
}

function fakeClient(): StartRequestClient {
  return {
    async claimNext() {
      return null;
    },
    async renew() {},
    async reportStep() {},
    async complete() {},
    async markWorkspaceCopied() {
      return true;
    },
    async reportCredentialWarning() {},
  };
}

interface ListedEntry {
  path: string;
  isFile: boolean;
}

async function listEntries(root: string): Promise<ListedEntry[]> {
  const entries: ListedEntry[] = [];
  async function visit(directory: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      entries.push({ path, isFile: entry.isFile() });
      if (entry.isDirectory()) await visit(path);
    }
  }
  await visit(root);
  return entries;
}

describe('host-only setup writes no credential files', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'no-credential-write-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('creates no ephemeral credential files or directories during host setup', async () => {
    const source = join(home, 'parent-workspace');
    await mkdir(source, { recursive: true });
    await writeFile(join(source, 'app.txt'), 'hello\n');

    await ensureHostId(home, SCOPE);
    await startFleetDaemon({
      homeDir: home,
      convexUrl: SCOPE,
      version: '1.2.3',
      spawn: vi.fn(() => fakeChild(4242)),
      waitForReady: async () => true,
    });
    await acquireFleetSingleton(home, SCOPE);
    await executeStartRequest({
      requestId: REQUEST_ID,
      deps: {
        homeDir: home,
        convexUrl: SCOPE,
        gitAvailable: false,
        githubTokenReader: async () => ({ token: 'ghp_secret_value' }),
      },
      client: fakeClient(),
      setup: {
        chatroomId: CHATROOM_ID,
        parentChatroomId: PARENT_ID,
        sourceMachineId: 'machine-parent',
        sourceWorkingDir: source,
      },
    });

    const copiedFile = join(workspaceDirForChatroom(CHATROOM_ID, source, home, SCOPE), 'app.txt');
    expect(await readFile(copiedFile, 'utf8')).toBe('hello\n');
    await expect(stat(join(fleetDir(home, SCOPE), 'state.json'))).resolves.toBeTruthy();

    const chatroomRoot = join(home, '.chatroom');
    const entries = await listEntries(chatroomRoot);
    const files = entries.filter((entry) => entry.isFile).map((entry) => entry.path);
    expect(files.length).toBeGreaterThan(0);
    for (const entry of entries) {
      const segments = relative(chatroomRoot, entry.path).split(sep);
      expect(segments).not.toContain('credentials');
      expect(segments).not.toContain('outbox');
      expect(entry.path).not.toMatch(/\.(token|auth-token|github-token)$/);
    }
    for (const file of files) {
      expect(await readFile(file, 'utf8')).not.toContain('ghp_secret_value');
    }
  });
});
