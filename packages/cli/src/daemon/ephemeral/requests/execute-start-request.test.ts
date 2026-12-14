import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Id } from '../../../api.js';
import type { MachineCredentialClient } from '../auth/machine-credential-client.js';
import type { CreateDeps } from '../deps.js';
import { executeStartRequest } from './execute-start-request.js';
import type {
  ClaimedStartRequest,
  EphemeralStartRequestId,
  StartRequestClient,
} from './start-request-client.js';
import { workspaceDirForChatroom } from '../paths.js';
import { FleetCauseError } from '../runtime/errors.js';
import { FakeContainerRuntime } from '../runtime/fake-container-runtime.js';
import { detectGitAvailable } from '../workspace/workspace-copy.js';

const IMAGE = 'chatroom-ephemeral:1.0.0';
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
  reportFailure: Error | null = null;
  warningFailure: Error | null = null;

  async claimNext(): Promise<ClaimedStartRequest | null> {
    return null;
  }

  async renew(): Promise<void> {}

  async reportStep(input: Parameters<StartRequestClient['reportStep']>[0]): Promise<void> {
    if (this.reportFailure !== null) throw this.reportFailure;
    this.reports.push(input);
  }

  async complete(input: Parameters<StartRequestClient['complete']>[0]): Promise<void> {
    this.order.push('complete');
    this.completes.push(input);
  }

  async markWorkspaceCopied(
    input: Parameters<StartRequestClient['markWorkspaceCopied']>[0]
  ): Promise<void> {
    this.copies.push(input);
  }

  async reportCredentialWarning(
    input: Parameters<StartRequestClient['reportCredentialWarning']>[0]
  ): Promise<void> {
    if (this.warningFailure !== null) throw this.warningFailure;
    this.order.push('warning');
    this.warningReports.push(input);
  }
}

class FakeCredentials implements MachineCredentialClient {
  session: 'active' | 'revoked' | 'unknown' = 'active';
  mintFailure: unknown = null;

  async mint(): Promise<{ credential: string }> {
    if (this.mintFailure !== null) throw this.mintFailure;
    return { credential: 'crm_proof-token' };
  }

  async revoke(): Promise<void> {}

  async validateHostSession(): Promise<'active' | 'revoked' | 'unknown'> {
    return this.session;
  }
}

describe('executeStartRequest', () => {
  let home: string;
  let credentials: FakeCredentials;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'start-executor-'));
    credentials = new FakeCredentials();
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  function deps(runtime: FakeContainerRuntime): CreateDeps {
    return {
      runtime,
      homeDir: home,
      convexUrl: BACKEND,
      credentialClient: credentials,
      registrationProbe: {
        isConnected: async () => true,
        machineExists: async () => true,
      },
      githubTokenReader: async () => ({
        token: null,
        reason: 'gh is not installed',
        code: 'gh-missing',
      }),
    };
  }

  it('reports every step and completes ready with the machine id', async () => {
    const runtime = new FakeContainerRuntime();
    const client = new RecordingClient();

    await executeStartRequest({ requestId: REQUEST_ID, deps: deps(runtime), client, image: IMAGE });

    expect(client.reports.map((report) => `${report.step}:${report.state}`)).toEqual([
      'prepare-image:succeeded',
      'deliver-credentials:running',
      'deliver-credentials:running',
      'deliver-credentials:succeeded',
      'create-machine:running',
      'create-machine:succeeded',
      'open-channel:running',
      'open-channel:succeeded',
      'register-daemon:running',
      'register-daemon:succeeded',
    ]);
    expect(client.reports[2]).toMatchObject({
      step: 'deliver-credentials',
      state: 'running',
      machineId: 'machine-0000',
    });
    expect(client.completes).toEqual([
      { requestId: REQUEST_ID, status: 'ready', machineId: 'machine-0000' },
    ]);
  });

  it('reports image-unavailable at the image step', async () => {
    const runtime = new FakeContainerRuntime({
      imageAvailable: false,
      pullError: new Error('offline'),
    });
    const client = new RecordingClient();

    await executeStartRequest({ requestId: REQUEST_ID, deps: deps(runtime), client, image: IMAGE });

    expect(client.reports).toEqual([]);
    expect(client.completes).toEqual([
      {
        requestId: REQUEST_ID,
        status: 'failed',
        errorCategory: 'image-unavailable',
        failedStep: 'prepare-image',
      },
    ]);
  });

  it('maps a backend mint failure to credential-failed at step three', async () => {
    const runtime = new FakeContainerRuntime();
    const client = new RecordingClient();
    credentials.mintFailure = new FleetCauseError('backend-unavailable', 'No session');

    await executeStartRequest({ requestId: REQUEST_ID, deps: deps(runtime), client, image: IMAGE });

    expect(client.completes).toEqual([
      {
        requestId: REQUEST_ID,
        status: 'failed',
        errorCategory: 'credential-failed',
        failedStep: 'deliver-credentials',
      },
    ]);
  });

  it('maps an unknown mint failure to the step default', async () => {
    const runtime = new FakeContainerRuntime();
    const client = new RecordingClient();
    credentials.mintFailure = new Error('unexpected mint failure');

    await executeStartRequest({ requestId: REQUEST_ID, deps: deps(runtime), client, image: IMAGE });

    expect(client.completes).toEqual([
      {
        requestId: REQUEST_ID,
        status: 'failed',
        errorCategory: 'credential-failed',
        failedStep: 'deliver-credentials',
      },
    ]);
  });

  it('copies the setup workspace, reports it before the steps and mounts it', async () => {
    const source = join(home, 'parent-workspace');
    await mkdir(source, { recursive: true });
    await writeFile(join(source, 'file.txt'), 'hello\n');
    const target = workspaceDirForChatroom(CHATROOM_ID, home, BACKEND);
    const runtime = new FakeContainerRuntime();
    const client = new RecordingClient();

    await executeStartRequest({
      requestId: REQUEST_ID,
      deps: deps(runtime),
      client,
      image: IMAGE,
      setup: {
        chatroomId: CHATROOM_ID,
        parentChatroomId: PARENT_ID,
        sourceMachineId: 'machine-parent',
        sourceWorkingDir: source,
      },
    });

    expect(client.copies).toEqual([{ chatroomId: CHATROOM_ID, workingDir: target }]);
    expect(await readFile(join(target, 'file.txt'), 'utf8')).toBe('hello\n');
    expect(runtime.createInputs[0]?.workspace).toEqual({
      hostPath: target,
      target: '/workspace',
    });
    expect(client.completes).toEqual([
      { requestId: REQUEST_ID, status: 'ready', machineId: 'machine-0000' },
    ]);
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
      const target = workspaceDirForChatroom(CHATROOM_ID, home, BACKEND);
      const runtime = new FakeContainerRuntime();
      const client = new RecordingClient();

      await executeStartRequest({
        requestId: REQUEST_ID,
        deps: deps(runtime),
        client,
        image: IMAGE,
        setup: {
          chatroomId: CHATROOM_ID,
          parentChatroomId: PARENT_ID,
          sourceMachineId: 'machine-parent',
          sourceWorkingDir: selected,
        },
      });

      const reportedWorkingDir = client.copies[0]?.workingDir;
      if (reportedWorkingDir === undefined) throw new Error('No workspace directory was reported');
      expect(reportedWorkingDir).toBe(join(target, 'apps', 'webapp'));
      expect(await readFile(join(reportedWorkingDir, 'project.json'), 'utf8')).toBe(
        '{"name":"webapp"}\n'
      );
      expect(gitIn(reportedWorkingDir, ['log', '-1', '--format=%s'])).toBe('add webapp project');

      await writeFile(join(reportedWorkingDir, 'project.json'), '{"name":"child-webapp"}\n');
      expect(gitIn(reportedWorkingDir, ['status', '--porcelain'])).toContain(
        'apps/webapp/project.json'
      );
      expect(await readFile(join(selected, 'project.json'), 'utf8')).toBe('{"name":"webapp"}\n');
      expect(runtime.createInputs[0]?.workspace).toEqual({
        hostPath: target,
        target: '/workspace',
      });
    }
  );

  it('fails a missing workspace copy with no failed step and removes the temp folder', async () => {
    const runtime = new FakeContainerRuntime();
    const client = new RecordingClient();
    const chatroomId = 'chatroom-missing' as Id<'chatroom_rooms'>;
    const target = workspaceDirForChatroom(chatroomId, home, BACKEND);

    await executeStartRequest({
      requestId: REQUEST_ID,
      deps: deps(runtime),
      client,
      image: IMAGE,
      setup: {
        chatroomId,
        parentChatroomId: PARENT_ID,
        sourceMachineId: 'machine-parent',
        sourceWorkingDir: join(home, 'missing-source'),
      },
    });

    expect(client.copies).toEqual([]);
    expect(runtime.events).toEqual([]);
    expect(client.completes).toEqual([
      { requestId: REQUEST_ID, status: 'failed', errorCategory: 'workspace-missing' },
    ]);
    await expect(stat(target)).rejects.toBeTruthy();
  });

  it('discards the copied workspace in the passed scope when the create fails', async () => {
    const source = join(home, 'parent-workspace');
    await mkdir(source, { recursive: true });
    await writeFile(join(source, 'file.txt'), 'hello\n');
    const target = workspaceDirForChatroom(CHATROOM_ID, home, BACKEND);
    const runtime = new FakeContainerRuntime({
      beforeCreate: async () => {
        throw new Error('docker refused the create');
      },
    });
    const client = new RecordingClient();

    await executeStartRequest({
      requestId: REQUEST_ID,
      deps: deps(runtime),
      client,
      image: IMAGE,
      setup: {
        chatroomId: CHATROOM_ID,
        parentChatroomId: PARENT_ID,
        sourceMachineId: 'machine-parent',
        sourceWorkingDir: source,
      },
    });

    expect(client.completes[0]?.status).toBe('failed');
    await expect(stat(target)).rejects.toBeTruthy();
  });

  it('reports the setup warning before the ready completion', async () => {
    const source = join(home, 'parent-warned-workspace');
    await mkdir(source, { recursive: true });
    await writeFile(join(source, 'file.txt'), 'hello\n');
    const runtime = new FakeContainerRuntime();
    const client = new RecordingClient();

    await executeStartRequest({
      requestId: REQUEST_ID,
      deps: deps(runtime),
      client,
      image: IMAGE,
      setup: {
        chatroomId: CHATROOM_ID,
        parentChatroomId: PARENT_ID,
        sourceMachineId: 'machine-parent',
        sourceWorkingDir: source,
      },
    });

    expect(client.warningReports).toEqual([{ chatroomId: CHATROOM_ID, warning: 'gh-missing' }]);
    expect(client.order).toEqual(['warning', 'complete']);
    expect(client.completes).toEqual([
      { requestId: REQUEST_ID, status: 'ready', machineId: 'machine-0000' },
    ]);
  });

  it('reports no warning when the create has none', async () => {
    const runtime = new FakeContainerRuntime();
    const client = new RecordingClient();
    const withToken = deps(runtime);
    withToken.githubTokenReader = async () => ({ token: 'ghp_example' });

    await executeStartRequest({ requestId: REQUEST_ID, deps: withToken, client, image: IMAGE });

    expect(client.warningReports).toEqual([]);
    expect(client.completes).toEqual([
      { requestId: REQUEST_ID, status: 'ready', machineId: 'machine-0000' },
    ]);
  });

  it('keeps the ready completion when the warning write fails', async () => {
    const source = join(home, 'parent-warning-fails');
    await mkdir(source, { recursive: true });
    await writeFile(join(source, 'file.txt'), 'hello\n');
    const runtime = new FakeContainerRuntime();
    const client = new RecordingClient();
    const warnings: string[] = [];
    client.warningFailure = new Error('backend offline');

    await executeStartRequest({
      requestId: REQUEST_ID,
      deps: deps(runtime),
      client,
      image: IMAGE,
      setup: {
        chatroomId: CHATROOM_ID,
        parentChatroomId: PARENT_ID,
        sourceMachineId: 'machine-parent',
        sourceWorkingDir: source,
      },
      warn: (message) => warnings.push(message),
    });

    expect(client.completes).toEqual([
      { requestId: REQUEST_ID, status: 'ready', machineId: 'machine-0000' },
    ]);
    expect(
      warnings.some((warning) => warning.includes('Could not report the credential warning'))
    ).toBe(true);
  });

  it('warns on a progress write failure and still completes the create', async () => {
    const runtime = new FakeContainerRuntime();
    const client = new RecordingClient();
    const warnings: string[] = [];
    client.reportFailure = new Error('backend offline');

    await executeStartRequest({
      requestId: REQUEST_ID,
      deps: deps(runtime),
      client,
      image: IMAGE,
      warn: (message) => warnings.push(message),
    });

    expect(runtime.events).toContain('start');
    expect(client.completes).toEqual([
      { requestId: REQUEST_ID, status: 'ready', machineId: 'machine-0000' },
    ]);
    expect(warnings.some((warning) => warning.includes('Could not report step'))).toBe(true);
  });
});
