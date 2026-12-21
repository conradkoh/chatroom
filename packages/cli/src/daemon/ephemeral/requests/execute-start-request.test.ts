import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Id } from '../../../api.js';
import type { HostDeps } from '../deps.js';
import { executeStartRequest } from './execute-start-request.js';
import type {
  ClaimedStartRequest,
  EphemeralStartRequestId,
  StartRequestClient,
} from './start-request-client.js';
import { workspaceDirForChatroom, workspacesDir } from '../paths.js';
import { detectGitAvailable } from '../workspace/workspace-copy.js';

const BACKEND = 'http://127.0.0.1:3210';
const REQUEST_ID = 'request-1' as unknown as EphemeralStartRequestId;
const CHATROOM_ID = 'chatroom-1' as Id<'chatroom_rooms'>;
const PARENT_ID = 'parent-1' as Id<'chatroom_rooms'>;
const HOST_HAS_GIT = await detectGitAvailable();

/** Run one real Git command with an isolated commit identity. */
function gitIn(cwd: string, args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.email=start@example.com', '-c', 'user.name=Start Test', ...args],
    { cwd, encoding: 'utf8' }
  ).trim();
}

class RecordingClient implements StartRequestClient {
  readonly reports: Parameters<StartRequestClient['reportStep']>[0][] = [];
  readonly completes: Parameters<StartRequestClient['complete']>[0][] = [];
  readonly copies: Parameters<StartRequestClient['markWorkspaceCopied']>[0][] = [];
  readonly warningReports: Parameters<StartRequestClient['reportCredentialWarning']>[0][] = [];
  /** The terminal-write order, so a test can prove the warning lands first. */
  readonly order: string[] = [];
  /** Mirrors the backend step table so ready enforces succeeded step reports. */
  readonly stepStates = new Map<string, string>();
  reportFailure: Error | null = null;
  warningFailure: Error | null = null;
  copyResult: boolean | Error = true;

  async claimNext(): Promise<ClaimedStartRequest | null> {
    return null;
  }

  async renew(): Promise<void> {}

  async reportStep(input: Parameters<StartRequestClient['reportStep']>[0]): Promise<void> {
    if (this.reportFailure !== null) throw this.reportFailure;
    this.reports.push(input);
    this.stepStates.set(input.step, input.state);
  }

  async complete(input: Parameters<StartRequestClient['complete']>[0]): Promise<void> {
    this.order.push('complete');
    if (
      input.status === 'ready' &&
      (this.stepStates.get('copy-workspace') !== 'succeeded' ||
        this.stepStates.get('register-workspace') !== 'succeeded')
    ) {
      throw new Error('Every step must succeed before the request is ready');
    }
    this.completes.push(input);
  }

  async markWorkspaceCopied(
    input: Parameters<StartRequestClient['markWorkspaceCopied']>[0]
  ): Promise<boolean> {
    this.copies.push(input);
    if (this.copyResult instanceof Error) throw this.copyResult;
    return this.copyResult;
  }

  async reportCredentialWarning(
    input: Parameters<StartRequestClient['reportCredentialWarning']>[0]
  ): Promise<void> {
    if (this.warningFailure !== null) throw this.warningFailure;
    this.order.push('warning');
    this.warningReports.push(input);
  }
}

describe('executeStartRequest', () => {
  let home: string;
  let source: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'start-executor-'));
    source = join(home, 'parent-workspace');
    await mkdir(source, { recursive: true });
    await writeFile(join(source, 'file.txt'), 'hello\n');
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  function deps(overrides: Partial<HostDeps> = {}): HostDeps {
    return {
      homeDir: home,
      convexUrl: BACKEND,
      githubTokenReader: async () => ({
        token: null,
        reason: 'gh is not installed',
        code: 'gh-missing',
      }),
      ...overrides,
    };
  }

  function setup(sourceWorkingDir = source) {
    return {
      chatroomId: CHATROOM_ID,
      parentChatroomId: PARENT_ID,
      sourceMachineId: 'machine-parent',
      sourceWorkingDir,
    };
  }

  it('copies, registers and completes ready in the three-step host order', async () => {
    const client = new RecordingClient();
    const target = workspaceDirForChatroom(CHATROOM_ID, source, home, BACKEND);
    expect(target).toBe(join(workspacesDir(home, BACKEND), 'parent-workspace-chatroom-1'));

    await executeStartRequest({
      requestId: REQUEST_ID,
      deps: deps({ githubTokenReader: async () => ({ token: 'ghp_example' }) }),
      client,
      setup: setup(),
    });

    expect(client.reports.map((report) => `${report.step}:${report.state}`)).toEqual([
      'copy-workspace:running',
      'copy-workspace:succeeded',
      'register-workspace:running',
      'register-workspace:succeeded',
    ]);
    expect(client.reports.every((report) => !('machineId' in report))).toBe(true);
    expect(client.copies).toEqual([{ chatroomId: CHATROOM_ID, workingDir: target }]);
    expect(await readFile(join(target, 'file.txt'), 'utf8')).toBe('hello\n');
    expect(client.completes).toEqual([{ requestId: REQUEST_ID, status: 'ready' }]);
  });

  it.skipIf(!HOST_HAS_GIT)(
    'reports the selected nested directory with its project files and Git history',
    async () => {
      const repository = join(home, 'parent-repository');
      const selected = join(repository, 'apps', 'webapp');
      await mkdir(selected, { recursive: true });
      await writeFile(join(selected, 'project.json'), '{"name":"webapp"}\n');
      gitIn(repository, ['init', '-q']);
      gitIn(repository, ['add', 'apps/webapp/project.json']);
      gitIn(repository, ['commit', '-qm', 'add webapp project']);
      const target = workspaceDirForChatroom(CHATROOM_ID, selected, home, BACKEND);
      expect(target).toBe(join(workspacesDir(home, BACKEND), 'webapp-chatroom-1'));
      const client = new RecordingClient();

      await executeStartRequest({
        requestId: REQUEST_ID,
        deps: deps({ githubTokenReader: async () => ({ token: 'ghp_example' }) }),
        client,
        setup: setup(selected),
      });

      const reportedWorkingDir = client.copies[0]?.workingDir;
      if (reportedWorkingDir === undefined) throw new Error('No workspace directory was reported');
      expect(reportedWorkingDir).toBe(join(target, 'apps', 'webapp'));
      expect(await readFile(join(reportedWorkingDir, 'project.json'), 'utf8')).toBe(
        '{"name":"webapp"}\n'
      );
      expect(gitIn(reportedWorkingDir, ['log', '-1', '--format=%s'])).toBe('add webapp project');
      expect(gitIn(target, ['config', '--local', '--get', 'credential.helper'])).toBe(
        '!gh auth git-credential'
      );

      await writeFile(join(reportedWorkingDir, 'project.json'), '{"name":"child-webapp"}\n');
      expect(await readFile(join(selected, 'project.json'), 'utf8')).toBe('{"name":"webapp"}\n');
      expect(client.completes).toEqual([{ requestId: REQUEST_ID, status: 'ready' }]);
    }
  );

  it('fails a missing workspace copy with no failed step and removes the temp folder', async () => {
    const client = new RecordingClient();
    const chatroomId = 'chatroom-missing' as Id<'chatroom_rooms'>;
    const missingSource = join(home, 'missing-source');
    const target = workspaceDirForChatroom(chatroomId, missingSource, home, BACKEND);
    expect(target).toBe(join(workspacesDir(home, BACKEND), 'missing-source-chatroom-missing'));

    await executeStartRequest({
      requestId: REQUEST_ID,
      deps: deps(),
      client,
      setup: { ...setup(missingSource), chatroomId },
    });

    expect(client.copies).toEqual([]);
    expect(client.completes).toEqual([
      { requestId: REQUEST_ID, status: 'failed', errorCategory: 'workspace-missing' },
    ]);
    await expect(stat(target)).rejects.toBeTruthy();
  });

  it('fails workspace-register-failed and removes the copy when registration returns false', async () => {
    const client = new RecordingClient();
    client.copyResult = false;
    const target = workspaceDirForChatroom(CHATROOM_ID, source, home, BACKEND);

    await executeStartRequest({
      requestId: REQUEST_ID,
      deps: deps(),
      client,
      setup: setup(),
    });

    expect(client.copies).toHaveLength(1);
    expect(client.completes).toEqual([
      { requestId: REQUEST_ID, status: 'failed', errorCategory: 'workspace-register-failed' },
    ]);
    await expect(stat(target)).rejects.toBeTruthy();
  });

  it('fails workspace-register-failed and removes the copy when the report throws', async () => {
    const client = new RecordingClient();
    client.copyResult = new Error('backend offline');
    const target = workspaceDirForChatroom(CHATROOM_ID, source, home, BACKEND);

    await executeStartRequest({
      requestId: REQUEST_ID,
      deps: deps(),
      client,
      setup: setup(),
    });

    expect(client.completes).toEqual([
      { requestId: REQUEST_ID, status: 'failed', errorCategory: 'workspace-register-failed' },
    ]);
    await expect(stat(target)).rejects.toBeTruthy();
  });

  it('reports the setup warning before the ready completion', async () => {
    const client = new RecordingClient();

    await executeStartRequest({
      requestId: REQUEST_ID,
      deps: deps(),
      client,
      setup: setup(),
    });

    expect(client.warningReports).toEqual([{ chatroomId: CHATROOM_ID, warning: 'gh-missing' }]);
    expect(client.order).toEqual(['warning', 'complete']);
    expect(client.completes).toEqual([{ requestId: REQUEST_ID, status: 'ready' }]);
  });

  it('keeps the ready completion when the warning write fails', async () => {
    const client = new RecordingClient();
    const warnings: string[] = [];
    client.warningFailure = new Error('backend offline');

    await executeStartRequest({
      requestId: REQUEST_ID,
      deps: deps(),
      client,
      setup: setup(),
      warn: (message) => warnings.push(message),
    });

    expect(client.completes).toEqual([{ requestId: REQUEST_ID, status: 'ready' }]);
    expect(
      warnings.some((warning) => warning.includes('Could not report the credential warning'))
    ).toBe(true);
  });

  it('warns on a progress write failure and rejects ready when steps did not succeed', async () => {
    const client = new RecordingClient();
    const warnings: string[] = [];
    client.reportFailure = new Error('backend offline');

    await expect(
      executeStartRequest({
        requestId: REQUEST_ID,
        deps: deps(),
        client,
        setup: setup(),
        warn: (message) => warnings.push(message),
      })
    ).rejects.toThrow('Every step must succeed before the request is ready');

    // The backend keeps the request live for requeue-and-retry recovery.
    expect(client.completes).toEqual([]);
    expect(warnings.some((warning) => warning.includes('Could not report step'))).toBe(true);
  });

  it('turns a throwing GitHub token reader into a gh-check-failed warning', async () => {
    const client = new RecordingClient();
    const warnings: string[] = [];

    await executeStartRequest({
      requestId: REQUEST_ID,
      deps: deps({
        githubTokenReader: async () => {
          throw new Error('keychain unavailable');
        },
      }),
      client,
      setup: setup(),
      warn: (message) => warnings.push(message),
    });

    expect(client.completes).toEqual([{ requestId: REQUEST_ID, status: 'ready' }]);
    expect(client.warningReports).toEqual([
      { chatroomId: CHATROOM_ID, warning: 'gh-check-failed' },
    ]);
    expect(
      warnings.some((warning) =>
        warning.includes('No GitHub token was available for the copied workspace')
      )
    ).toBe(true);
  });

  it('fails workspace-missing when a claimed request has no setup', async () => {
    const client = new RecordingClient();
    const warnings: string[] = [];

    await executeStartRequest({
      requestId: REQUEST_ID,
      deps: deps(),
      client,
      warn: (message) => warnings.push(message),
    });

    expect(client.completes).toEqual([
      { requestId: REQUEST_ID, status: 'failed', errorCategory: 'workspace-missing' },
    ]);
    expect(warnings.some((warning) => warning.includes('no workspace setup'))).toBe(true);
  });
});
