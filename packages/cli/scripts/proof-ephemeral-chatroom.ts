// fallow-ignore-file code-duplication complexity
/**
 * End-to-end proof for host-only ephemeral chatrooms.
 *
 * Run: pnpm --filter chatroom-cli proof:ephemeral-chatroom
 *
 * Prerequisites: the local Convex deployment on 127.0.0.1:3210 pushed by the
 * dev watcher. No Docker daemon, image pull or container is needed. The proof
 * uses a temporary HOME and an anonymous session, so it never touches the
 * developer's login or host state. A fake `docker` executable on PATH records
 * any accidental Docker call. It proves:
 *
 * - eligibility and create work with no Docker capability row;
 * - the parent workspace (including an uncommitted edit and an untracked file)
 *   is copied with its repository and remotes and isolated from the parent;
 * - the three host steps succeed, ready completes, and the primary workspace
 *   points at the host copy on the source machine;
 * - a pending backlog run dispatches once setup is ready;
 * - no Docker call occurs and no ephemeral machine row or credential exists;
 * - a missing source fails with workspace-missing and removes any partial copy;
 * - archive removes the copy and keeps the completed room and its history;
 * - delete removes the copy and all rows;
 * - archive records the copy host as its cleanup target.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { api } from '@workspace/backend/convex/_generated/api.js';
import { EPHEMERAL_RUN_MESSAGE } from '@workspace/backend/src/domain/entities/ephemeral-run.js';
import { DEFAULT_TEAM_PRESET_ID } from '@workspace/backend/src/domain/entities/team-presets.js';
import { ConvexHttpClient } from 'convex/browser';

import { logPath, statePath, workspaceDirForChatroom } from '../src/daemon/ephemeral/paths.js';

const cliRoot = join(import.meta.dir, '..');
const backendDir = join(cliRoot, '..', '..', 'services', 'backend');
const entry = join(cliRoot, 'dist', 'index.js');

/** The parent fixture's remote. It never needs to resolve: the proof reads it. */
const FIXTURE_ORIGIN = 'https://github.com/example/proof-parent.git';

function resolveNodeBinary(): string {
  const configured = process.env['CHATROOM_NODE_BIN'];
  if (configured !== undefined && configured.length > 0) return configured;
  const result = spawnSync('node', ['-p', 'process.execPath'], { encoding: 'utf8' });
  const resolved = result.stdout?.trim();
  return result.status === 0 && resolved !== undefined && resolved.length > 0 ? resolved : 'node';
}
const nodeBinary = resolveNodeBinary();

interface Result {
  status: number | null;
  stdout: string;
  stderr: string;
}

interface ChildView {
  chatroomId: string;
  name?: string;
  phase: 'preparing' | 'starting' | 'ready' | 'failed' | 'deleting' | 'delete-failed';
  machineId?: string;
  errorCategory?: string;
  failedStep?: string;
  deleteError?: string;
  credentialWarning?: string;
  missingParent: boolean;
}

interface StartRecord {
  status: string;
  steps: { id: string; state: string }[];
  machineId?: string;
}

let cliEnv: NodeJS.ProcessEnv = process.env;
let home = '';
let fleetConvexUrl = '';
let dockerMarker = '';
let dockerShimInstalled = false;
const allOutput: string[] = [];

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
}

function truncate(text: string, limit = 2_000): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}…`;
}

function spawnResult(result: {
  status: number | null;
  stdout: string | null;
  stderr: string | null;
}): Result {
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function record(result: Result): Result {
  allOutput.push(result.stdout, result.stderr);
  return result;
}

function run(args: string[], env: NodeJS.ProcessEnv = cliEnv): Result {
  return record(spawnResult(spawnSync(nodeBinary, [entry, ...args], { encoding: 'utf8', env })));
}

function git(args: string[], cwd: string): Result {
  return record(spawnResult(spawnSync('git', args, { encoding: 'utf8', cwd })));
}

function must(result: Result, label: string): Result {
  assert(
    result.status === 0,
    `${label} exited ${String(result.status)}\nstdout:\n${truncate(result.stdout)}\nstderr:\n${truncate(result.stderr)}`
  );
  return result;
}

function parseJson(text: string, label: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${label} did not print valid JSON:\n${truncate(text)}`);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resolveLocalConvexUrl(): string {
  const configured = process.env['CONVEX_URL'];
  if (configured !== undefined && configured.length > 0) {
    const url = new URL(configured);
    return `http://127.0.0.1:${url.port}`;
  }
  const configPath = join(backendDir, '.convex', 'local', 'default', 'config.json');
  assert(existsSync(configPath), `the local Convex config is missing at ${configPath}`);
  const config = parseJson(readFileSync(configPath, 'utf8'), 'local Convex config') as {
    ports?: { cloud?: number };
  };
  const port = config.ports?.cloud;
  assert(typeof port === 'number' && port > 0, 'the local Convex config has no cloud port');
  return `http://127.0.0.1:${port}`;
}

function ensureBuild(): void {
  console.log('Building the CLI bundle...');
  const built = spawnSync('bun', ['run', 'build'], { cwd: cliRoot, stdio: 'inherit' });
  assert(built.status === 0, 'CLI build failed');
}

async function writeAuthFile(convexUrl: string, sessionId: string): Promise<void> {
  const dir = join(home, '.chatroom');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const auth = {
    version: 2,
    sessions: { [convexUrl]: { sessionId, createdAt: new Date().toISOString() } },
  };
  writeFileSync(
    join(dir, 'auth.jsonc'),
    `// Temporary proof session\n${JSON.stringify(auth, null, 2)}\n`,
    { mode: 0o600 }
  );
}

/** Write the machine identity the workspace host advertises as `servedMachineId`. */
async function writeMachineConfig(convexUrl: string, machineId: string): Promise<void> {
  const dir = join(home, '.chatroom');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const config = {
    version: '1',
    machines: {
      [convexUrl]: {
        machineId,
        hostname: 'proof-host',
        os: process.platform,
        registeredAt: new Date().toISOString(),
        lastSyncedAt: new Date().toISOString(),
        availableHarnesses: ['opencode-sdk'],
        harnessVersions: {},
      },
    },
  };
  writeFileSync(join(dir, 'machine.json'), `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
}

/** Install a docker shim that records any call and fails it. */
async function installDockerShim(root: string): Promise<void> {
  const binDir = join(root, 'bin');
  await mkdir(binDir, { recursive: true });
  dockerMarker = join(root, 'docker-was-called');
  const script = `#!/bin/sh\necho "$@" >> "${dockerMarker}"\nexit 1\n`;
  const path = join(binDir, 'docker');
  writeFileSync(path, script, { mode: 0o755 });
  await chmod(path, 0o755);
  dockerShimInstalled = true;
  cliEnv = {
    ...cliEnv,
    PATH: `${binDir}:${process.env['PATH'] ?? ''}`,
  };
}

/** Prove the shim is active and no command reached it. */
function assertNoDockerCall(message: string): void {
  assert(dockerShimInstalled, 'the docker shim is installed');
  assert(!existsSync(dockerMarker), message);
}

async function createSession(convexUrl: string): Promise<string> {
  const webSessionId = `proof-web-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const client = new ConvexHttpClient(convexUrl);
  try {
    await client.mutation(api.auth.loginAnon, { sessionId: webSessionId as never });
    const request = await client.mutation(api.cliAuth.createAuthRequest, {
      deviceName: 'proof-ephemeral-chatroom',
    });
    const approved = await client.mutation(api.cliAuth.approveAuthRequest, {
      requestId: request.requestId,
      sessionId: webSessionId as never,
    });
    assert(approved.success, `approveAuthRequest failed: ${approved.error}`);
    const status = await client.query(api.cliAuth.getAuthRequestStatus, {
      requestId: request.requestId,
    });
    assert(status.status === 'approved', 'the CLI auth request is approved');
    return status.sessionId;
  } catch (error) {
    throw new Error(
      `Could not create a CLI session; is the local deployment running with self signup?\n${(error as Error).message}`
    );
  }
}

function convexData(table: string): Record<string, unknown>[] {
  const result = spawnSync(
    'npx',
    ['convex', 'data', table, '--deployment', 'local', '--format', 'json'],
    { cwd: backendDir, encoding: 'utf8' }
  );
  if (result.status !== 0) {
    throw new Error(
      `npx convex data ${table} failed\nstdout:\n${truncate(result.stdout ?? '')}\nstderr:\n${truncate(result.stderr ?? '')}`
    );
  }
  const parsed = parseJson(result.stdout ?? '', `convex data ${table}`);
  assert(Array.isArray(parsed), `convex data ${table} printed a JSON array`);
  return parsed as Record<string, unknown>[];
}

async function waitFor<T>(
  label: string,
  fn: () => Promise<T | null>,
  timeoutMs = 120_000
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value !== null) return value;
    if (Date.now() > deadline)
      throw new Error(`Timed out after ${timeoutMs} ms waiting for ${label}`);
    await delay(500);
  }
}

async function children(
  client: ConvexHttpClient,
  sessionId: string,
  parentChatroomId: string
): Promise<ChildView[]> {
  return (await client.query(api.chatrooms.listEphemeralChildren, {
    sessionId: sessionId as never,
    parentChatroomId: parentChatroomId as never,
  })) as ChildView[];
}

async function childPhase(
  client: ConvexHttpClient,
  sessionId: string,
  parentChatroomId: string,
  chatroomId: string
): Promise<ChildView | null> {
  const rows = await children(client, sessionId, parentChatroomId);
  return rows.find((row) => row.chatroomId === chatroomId) ?? null;
}

function daemonStop(): void {
  run(['ephemeral', 'daemon', 'stop']);
}

function logTail(): string {
  const path = logPath(home, fleetConvexUrl);
  if (!existsSync(path)) return '(no workspace host log)';
  return truncate(readFileSync(path, 'utf8'));
}

function hostIdFromState(): string {
  const raw = parseJson(readFileSync(statePath(home, fleetConvexUrl), 'utf8'), 'host state') as {
    hostId?: unknown;
    fleetId?: unknown;
  };
  const hostId = typeof raw.hostId === 'string' ? raw.hostId : raw.fleetId;
  assert(typeof hostId === 'string' && hostId.length > 0, 'the host state records a host id');
  return hostId;
}

async function seedFixtureRepo(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  must(git(['init', '-q'], dir), 'git init');
  must(git(['remote', 'add', 'origin', FIXTURE_ORIGIN], dir), 'git remote add');
  writeFileSync(join(dir, 'tracked.txt'), 'base\n');
  must(git(['add', 'tracked.txt'], dir), 'git add');
  must(
    git(
      ['-c', 'user.email=proof@example.com', '-c', 'user.name=Proof', 'commit', '-qm', 'base'],
      dir
    ),
    'git commit'
  );
  // One uncommitted edit and one untracked file.
  writeFileSync(join(dir, 'tracked.txt'), 'base\nedited\n');
  writeFileSync(join(dir, 'untracked.txt'), 'untracked\n');
}

// fallow-ignore-next-line complexity
async function main(): Promise<void> {
  const convexUrl = resolveLocalConvexUrl();
  fleetConvexUrl = convexUrl;
  console.log(`Local Convex: ${convexUrl}`);
  ensureBuild();

  home = await mkdtemp(join(tmpdir(), 'ce-'));
  cliEnv = { ...process.env, HOME: home, CHATROOM_CONVEX_URL: convexUrl };
  await installDockerShim(home);
  const sessionId = await createSession(convexUrl);
  await writeAuthFile(convexUrl, sessionId);
  const client = new ConvexHttpClient(convexUrl);
  const workspaceMachineId = `proof-workspace-${Date.now()}`;
  await writeMachineConfig(convexUrl, workspaceMachineId);
  console.log(`Temporary HOME: ${home}`);

  // ── The workspace host: a registered machine with no Docker requirement ──
  await client.mutation(api.machines.register, {
    sessionId: sessionId as never,
    machineId: workspaceMachineId,
    hostname: 'proof-host',
    os: process.platform,
    availableHarnesses: ['opencode-sdk'],
  });

  const fixtureRoot = await mkdtemp(join(tmpdir(), 'chatroom-proof-workspace-'));
  const fixtureDir = join(fixtureRoot, 'parent');
  await seedFixtureRepo(fixtureDir);

  daemonStop();
  must(run(['ephemeral', 'daemon', 'start']), 'daemon start');
  const hostId = await waitFor('the host state file', async () => {
    try {
      return hostIdFromState();
    } catch {
      return null;
    }
  });
  assertNoDockerCall('daemon start called no Docker');
  console.log('✅ the workspace host daemon started without Docker');

  // ── A main parent with a primary workspace on that machine ───────────────
  const parent = (await client.mutation(api.chatrooms.createWithWorkspace, {
    sessionId: sessionId as never,
    teamStructureId: DEFAULT_TEAM_PRESET_ID,
    machineId: workspaceMachineId,
    workingDir: fixtureDir,
  })) as { chatroomId: string };
  const parentChatroomId = parent.chatroomId;

  await waitFor('the workspace host to appear in eligibility', async () => {
    const eligibility = await client.query(api.chatrooms.getEphemeralEligibility, {
      sessionId: sessionId as never,
      parentChatroomId: parentChatroomId as never,
    });
    return eligibility.eligible ? eligibility : null;
  });
  console.log('✅ the parent is eligible without Docker');

  // ── Create, listing exclusion, backlog run and three-step ready ──────────
  const itemId = (await client.mutation(api.backlog.createBacklogItem, {
    sessionId: sessionId as never,
    chatroomId: parentChatroomId as never,
    content: 'Proof item from the child',
    createdBy: 'user',
  })) as string;
  const first = (await client.mutation(api.chatrooms.createEphemeralChatroom, {
    sessionId: sessionId as never,
    parentChatroomId: parentChatroomId as never,
    idempotencyKey: 'proof-child-1',
    runBacklogItemId: itemId as never,
  })) as { chatroomId: string; startRequestId: string };

  const listing = (await client.query(api.chatrooms.listByUser, {
    sessionId: sessionId as never,
  })) as { _id: string; type: string }[];
  assert(
    !listing.some((room) => room._id === first.chatroomId),
    'the child is absent from the main listing'
  );
  assert(
    listing.some((room) => room._id === parentChatroomId && room.type === 'main'),
    'the parent is listed with type main'
  );
  const preparing = await childPhase(client, sessionId, parentChatroomId, first.chatroomId);
  assert(
    preparing?.phase === 'preparing',
    `the child starts preparing (got ${String(preparing?.phase)})`
  );
  console.log('✅ the child is hidden from the main list and preparing under its parent');

  const ready = await waitFor('the child to become ready', async () => {
    const row = await childPhase(client, sessionId, parentChatroomId, first.chatroomId);
    if (row === null) return null;
    if (row.phase === 'failed') {
      throw new Error(`the child failed: ${String(row.errorCategory)} ${String(row.failedStep)}`);
    }
    return row.phase === 'ready' ? row : null;
  });
  const request = (await client.query(api.ephemeralStarts.get, {
    sessionId: sessionId as never,
    requestId: first.startRequestId as never,
  })) as StartRecord;
  assert(request.status === 'ready', `the request is ready (got ${request.status})`);
  assert(
    request.steps.map((step) => step.id).join(',') ===
      'claim-host,copy-workspace,register-workspace',
    'the three steps are reported in order'
  );
  assert(
    request.steps.every((step) => step.state === 'succeeded'),
    'every step succeeded'
  );
  assert(request.machineId === undefined, 'the ready request stores no machine id');

  const copyDir = workspaceDirForChatroom(first.chatroomId, fixtureDir, home, fleetConvexUrl);
  assert(existsSync(copyDir), 'the host copied the parent workspace');
  assert(
    basename(copyDir) === `parent-${first.chatroomId}`,
    `the copy folder carries the project prefix (got ${basename(copyDir)})`
  );
  const primary = (await client.query(api.workspaces.getPrimaryWorkspaceForChatroom, {
    sessionId: sessionId as never,
    chatroomId: first.chatroomId as never,
  })) as { machineId: string; workingDir: string } | null;
  assert(primary !== null, 'the ready child has a primary workspace');
  assert(primary.machineId === workspaceMachineId, 'the child runs on the source machine');
  assert(primary.workingDir === copyDir, 'the child workspace is the host copy');
  assert(
    (await readFile(join(copyDir, 'tracked.txt'), 'utf8')).includes('edited'),
    'the copy includes the uncommitted edit'
  );
  assert(existsSync(join(copyDir, 'untracked.txt')), 'the copy includes the untracked file');
  assert(existsSync(join(copyDir, '.git')), 'the copy carries a repository');
  assert(existsSync(join(copyDir, '.git', 'config')), 'the copy keeps the git config');
  assert(
    git(['rev-parse', '--is-inside-work-tree'], copyDir).stdout.trim() === 'true',
    'the copy is a work tree'
  );
  assert(
    git(['remote', '-v'], copyDir).stdout.includes(FIXTURE_ORIGIN),
    'the copy keeps the parent remotes'
  );

  const hostToken = spawnSync('gh', ['auth', 'token'], { encoding: 'utf8', env: cliEnv });
  const hostTokenAvailable = hostToken.status === 0 && (hostToken.stdout ?? '').trim().length > 0;
  const helper = git(['config', '--local', '--get', 'credential.helper'], copyDir);
  if (hostTokenAvailable) {
    assert(
      helper.stdout.trim() === '!gh auth git-credential',
      'the copy names the host gh credential helper'
    );
  } else {
    assert(helper.stdout.trim() === '', 'the copy has no credential helper without a host token');
    assert(
      ready.credentialWarning?.startsWith('gh-') === true,
      'the setup row names the missing host GitHub sign-in'
    );
  }

  // Editing the copy never changes the parent.
  writeFileSync(join(copyDir, 'tracked.txt'), 'base\nedited\nchild-only\n');
  assert(
    !(await readFile(join(fixtureDir, 'tracked.txt'), 'utf8')).includes('child-only'),
    'the child workspace is isolated from the parent'
  );
  console.log('✅ the copied workspace is on the source machine, isolated and registered');

  const setupRow = (await waitFor('the run dispatch to settle', async () => {
    const row = convexData('chatroom_ephemeralSetups').find(
      (candidate) => candidate['chatroomId'] === first.chatroomId
    );
    return row !== undefined && typeof row['runDispatchedAt'] === 'number' ? row : null;
  })) as Record<string, unknown>;
  assert(setupRow['copyHostId'] === hostId, 'the setup records the copy host');
  const childMessages = convexData('chatroom_messages').filter(
    (message) => message['chatroomId'] === first.chatroomId
  );
  assert(
    childMessages.some((message) => message['content'] === EPHEMERAL_RUN_MESSAGE),
    'the pending backlog run dispatched one message when setup became ready'
  );
  console.log('✅ the pending backlog run dispatched on ready');

  // ── No ephemeral machine row or machine credential exists ────────────────
  const machines = (await client.query(api.machines.getUserMachines, {
    sessionId: sessionId as never,
  })) as { machines: { machineId: string; type?: string }[] };
  assert(
    machines.machines.every((machine) => machine.type !== 'ephemeral'),
    'no ephemeral machine row exists'
  );
  assert(
    convexData('chatroom_machines').every(
      (row) => row['userId'] !== (setupRow['userId'] as string) || row['type'] !== 'ephemeral'
    ),
    'no stored ephemeral machine row exists'
  );
  assert(
    convexData('chatroom_machineCredentials').every(
      (row) => row['userId'] !== (setupRow['userId'] as string)
    ),
    'no machine credential exists for the setup owner'
  );
  console.log('✅ no ephemeral machine row or machine credential exists');

  // ── workspace-missing and retry ──────────────────────────────────────────
  const movedDir = `${fixtureDir}.moved`;
  await rename(fixtureDir, movedDir);
  const second = (await client.mutation(api.chatrooms.createEphemeralChatroom, {
    sessionId: sessionId as never,
    parentChatroomId: parentChatroomId as never,
    idempotencyKey: 'proof-child-2',
  })) as { chatroomId: string; startRequestId: string };

  const failed = await waitFor('the second child to fail', async () => {
    const row = await childPhase(client, sessionId, parentChatroomId, second.chatroomId);
    if (row === null) return null;
    return row.phase === 'failed' ? row : null;
  });
  assert(
    failed.errorCategory === 'workspace-missing',
    `the failure is workspace-missing (got ${String(failed.errorCategory)})`
  );
  assert(failed.failedStep === undefined, 'a workspace failure names no failed step');
  assert(
    !existsSync(workspaceDirForChatroom(second.chatroomId, fixtureDir, home, fleetConvexUrl)),
    'the failed copy left no temp folder'
  );
  await rename(movedDir, fixtureDir);

  const retried = (await client.mutation(api.chatrooms.retryEphemeralChatroom, {
    sessionId: sessionId as never,
    chatroomId: second.chatroomId as never,
  })) as { startRequestId: string };
  assert(retried.startRequestId !== second.startRequestId, 'the retry starts a new request');
  const secondReady = await waitFor('the retried child to become ready', async () => {
    const row = await childPhase(client, sessionId, parentChatroomId, second.chatroomId);
    if (row === null) return null;
    if (row.phase === 'failed') {
      throw new Error(`the retried child failed: ${String(row.errorCategory)}`);
    }
    return row.phase === 'ready' ? row : null;
  });
  assert(secondReady.phase === 'ready', 'the retried child is ready');
  const secondCopyDir = workspaceDirForChatroom(
    second.chatroomId,
    fixtureDir,
    home,
    fleetConvexUrl
  );
  assert(existsSync(secondCopyDir), 'the retry copied the workspace');
  const retriedRequest = (await client.query(api.ephemeralStarts.get, {
    sessionId: sessionId as never,
    requestId: retried.startRequestId as never,
  })) as StartRecord;
  assert(
    retriedRequest.steps.map((step) => step.id).join(',') ===
      'claim-host,copy-workspace,register-workspace',
    'the retried request reports the three steps in order'
  );
  assert(
    (await children(client, sessionId, parentChatroomId)).filter(
      (row) => row.chatroomId === second.chatroomId
    ).length === 1,
    'the retry did not create a second child'
  );
  console.log('✅ a missing workspace fails cleanly and a retry reuses the same child');

  // ── Archive keeps history and queues cleanup for the copy host ───────────
  must(run(['ephemeral', 'daemon', 'stop']), 'daemon stop before archive');
  await client.mutation(api.chatrooms.archive, {
    sessionId: sessionId as never,
    chatroomId: first.chatroomId as never,
  });
  const archivedSetup = convexData('chatroom_ephemeralSetups').find(
    (row) => row['chatroomId'] === first.chatroomId
  );
  assert(archivedSetup?.['cleanupKind'] === 'archive', 'archive records cleanupKind archive');
  assert(
    archivedSetup?.['deleteHostId'] === hostId,
    'archive records the copy host as its cleanup target'
  );
  assert(
    archivedSetup?.['copyHostId'] === hostId,
    'archive keeps the copy host fact until cleanup'
  );
  assert(existsSync(copyDir), 'archive does not remove the folder before the host acknowledges');
  assert(
    convexData('chatroom_rooms').some(
      (room) => room['_id'] === first.chatroomId && room['status'] === 'completed'
    ),
    'archive marks the room completed immediately'
  );
  console.log('✅ archive queued cleanup for the copy host and kept the completed room');

  must(run(['ephemeral', 'daemon', 'start']), 'daemon restart for cleanup');
  assertNoDockerCall('daemon restart called no Docker');
  await waitFor('the archived cleanup to settle', async () => {
    const setup = convexData('chatroom_ephemeralSetups').find(
      (row) => row['chatroomId'] === first.chatroomId
    );
    const room = convexData('chatroom_rooms').find((row) => row['_id'] === first.chatroomId);
    return setup === undefined && room?.['status'] === 'completed' ? true : null;
  });
  assert(existsSync(copyDir) === false, 'the archived copied folder is removed');
  assert(
    convexData('chatroom_messages').some(
      (message) =>
        message['chatroomId'] === first.chatroomId && message['content'] === EPHEMERAL_RUN_MESSAGE
    ),
    'the archived room keeps its message history'
  );
  assert(
    (await children(client, sessionId, parentChatroomId)).some(
      (child) => child.chatroomId === first.chatroomId && child.missingParent === false
    ),
    'the archived room row is kept'
  );
  console.log('✅ the host cleanup removed the archived copy and kept the room history');

  // ── Delete through the user path ─────────────────────────────────────────
  const deleteResult = (await client.mutation(api.chatrooms.deleteEphemeralChatroom, {
    sessionId: sessionId as never,
    chatroomId: second.chatroomId as never,
  })) as { status: string };
  assert(
    deleteResult.status === 'pending',
    `the delete waits for the host (got ${deleteResult.status})`
  );
  await waitFor('the deleted child to disappear', async () => {
    const rows = await children(client, sessionId, parentChatroomId);
    return rows.some((row) => row.chatroomId === second.chatroomId) ? null : true;
  });
  assert(
    !convexData('chatroom_rooms').some((room) => room['_id'] === second.chatroomId),
    'the deleted room row is gone'
  );
  assert(!existsSync(secondCopyDir), 'the delete removed the copied workspace folder');
  assert(
    !convexData('chatroom_ephemeralSetups').some((row) => row['chatroomId'] === second.chatroomId),
    'the setup row is gone'
  );
  assert(
    convexData('chatroom_workspaces').every((row) => row['chatroomId'] !== second.chatroomId),
    'the deleted child workspace rows are gone'
  );
  assert(
    convexData('chatroom_machineCredentials').every(
      (row) => row['userId'] !== (setupRow['userId'] as string)
    ),
    'no machine credential was created by delete'
  );
  assertNoDockerCall('delete called no Docker');
  console.log('✅ the user delete removed the copy and all rows');

  must(run(['ephemeral', 'daemon', 'stop']), 'final daemon stop');
  assertNoDockerCall('the whole proof called no Docker');
  await rm(home, { recursive: true, force: true });
  await rm(fixtureRoot, { recursive: true, force: true });
  console.log('\nPASS: host-only ephemeral chatroom proof');
}

main().catch(async (error: unknown) => {
  console.error(`\n❌ ${error instanceof Error ? error.message : String(error)}`);
  if (home.length > 0) {
    console.error(`\nWorkspace host log:\n${logTail()}`);
    daemonStop();
    await rm(home, { recursive: true, force: true });
  }
  process.exit(1);
});
