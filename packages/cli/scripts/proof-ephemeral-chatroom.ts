// fallow-ignore-file code-duplication complexity
/**
 * End-to-end proof for ephemeral chatrooms (slice 5).
 *
 * Run: pnpm --filter chatroom-cli proof:ephemeral-chatroom
 *
 * Prerequisites: the local Convex deployment on 127.0.0.1:3210 pushed by the
 * dev watcher, Docker and the fleet image. The proof uses a temporary HOME and
 * an anonymous session, so it never touches the developer's login or fleet. It
 * proves:
 *
 * - a child is created, absent from the main listing and present under its parent;
 * - the parent workspace (including an uncommitted edit and an untracked file)
 *   is copied with its repository and remotes, mounted and isolated;
 * - the copy names the host `gh` as its credential helper and the image carries
 *   `git` and `gh`;
 * - the child reads and writes the parent's backlog;
 * - a missing source fails with `workspace-missing` and no container;
 * - a retry starts a new request for the same child;
 * - a user delete removes the container, fleet record, temp folder and
 *   credential before the rows disappear;
 * - deleting the parent leaves the child with `missingParent`, and it still deletes.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { api } from '@workspace/backend/convex/_generated/api.js';
import { DEFAULT_TEAM_PRESET_ID } from '@workspace/backend/src/domain/entities/team-presets.js';
import { ConvexHttpClient } from 'convex/browser';

import { fleetImageRef } from '../src/daemon/ephemeral/image.js';
import {
  authCredentialPath,
  logPath,
  socketPath,
  statePath,
  workspaceDirForChatroom,
} from '../src/daemon/ephemeral/paths.js';
import { getVersion } from '../src/version.js';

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

interface FleetRecord {
  id: string;
  ephemeralChatroomId?: string;
  authCredentialId?: string;
}

let cliEnv: NodeJS.ProcessEnv = process.env;
let home = '';
let fleetConvexUrl = '';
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

function docker(args: string[]): Result {
  return record(spawnResult(spawnSync('docker', args, { encoding: 'utf8' })));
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

function ensureBuildAndImage(): string {
  console.log('Building the CLI bundle...');
  const built = spawnSync('bun', ['run', 'build'], { cwd: cliRoot, stdio: 'inherit' });
  assert(built.status === 0, 'CLI build failed');

  const image = fleetImageRef(getVersion());
  console.log(`Building ${image}...`);
  const imageBuild = spawnSync('bun', ['run', 'scripts/build-ephemeral-image.ts'], {
    cwd: cliRoot,
    stdio: 'inherit',
  });
  assert(imageBuild.status === 0, 'image build failed');
  return image;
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
    {
      mode: 0o600,
    }
  );
}

/** Write the machine identity the fleet daemon advertises as `servedMachineId`. */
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

function deleteChatroomRowForProof(chatroomId: string): void {
  const result = spawnSync(
    'npx',
    [
      'convex',
      'run',
      'dev:deleteChatroomRowForProof',
      JSON.stringify({ chatroomId }),
      '--deployment',
      'local',
    ],
    { cwd: backendDir, encoding: 'utf8' }
  );
  assert(
    result.status === 0,
    `deleting the parent row failed\nstdout:\n${truncate(result.stdout ?? '')}\nstderr:\n${truncate(result.stderr ?? '')}`
  );
}

async function waitFor<T>(
  label: string,
  fn: () => Promise<T | null>,
  timeoutMs = 300_000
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

function fleetRecords(): Record<string, FleetRecord> {
  const path = statePath(home, fleetConvexUrl);
  if (!existsSync(path)) return {};
  const state = parseJson(readFileSync(path, 'utf8'), 'fleet state') as {
    machines?: Record<string, FleetRecord>;
  };
  return state.machines ?? {};
}

function fleetRecordForChatroom(chatroomId: string): FleetRecord | undefined {
  return Object.values(fleetRecords()).find((record) => record.ephemeralChatroomId === chatroomId);
}

function daemonStop(): void {
  run(['ephemeral', 'daemon', 'stop']);
}

function logTail(): string {
  const path = logPath(home, fleetConvexUrl);
  if (!existsSync(path)) return '(no fleet log)';
  return truncate(readFileSync(path, 'utf8'));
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
  ensureBuildAndImage();

  home = await mkdtemp(join(tmpdir(), 'ce-'));
  cliEnv = { ...process.env, HOME: home, CHATROOM_CONVEX_URL: convexUrl };
  const sessionId = await createSession(convexUrl);
  await writeAuthFile(convexUrl, sessionId);
  const client = new ConvexHttpClient(convexUrl);
  const workspaceMachineId = `proof-workspace-${Date.now()}`;
  await writeMachineConfig(convexUrl, workspaceMachineId);
  console.log(`Temporary HOME: ${home}`);

  // ── The workspace host: a registered machine with Docker ─────────────────
  await client.mutation(api.machines.register, {
    sessionId: sessionId as never,
    machineId: workspaceMachineId,
    hostname: 'proof-host',
    os: process.platform,
    availableHarnesses: ['opencode-sdk'],
  });
  await client.mutation(api.machines.refreshCapabilities, {
    sessionId: sessionId as never,
    machineId: workspaceMachineId,
    availableHarnesses: ['opencode-sdk'],
    dockerAvailable: true,
  });

  const fixtureRoot = await mkdtemp(join(tmpdir(), 'chatroom-proof-workspace-'));
  const fixtureDir = join(fixtureRoot, 'parent');
  await seedFixtureRepo(fixtureDir);

  daemonStop();
  must(run(['ephemeral', 'daemon', 'start']), 'daemon start');
  assert(existsSync(socketPath(home, fleetConvexUrl)), 'the fleet daemon opened its socket');
  console.log('✅ the fleet daemon started and advertises the workspace machine');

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
  console.log('✅ the parent is eligible and targets its workspace host');

  // ── Create, listing exclusion and phase ──────────────────────────────────
  const first = (await client.mutation(api.chatrooms.createEphemeralChatroom, {
    sessionId: sessionId as never,
    parentChatroomId: parentChatroomId as never,
    idempotencyKey: 'proof-child-1',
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

  // ── Ready, copied workspace and isolation ────────────────────────────────
  const ready = await waitFor('the child to become ready', async () => {
    const row = await childPhase(client, sessionId, parentChatroomId, first.chatroomId);
    if (row === null) return null;
    if (row.phase === 'failed') {
      throw new Error(`the child failed: ${String(row.errorCategory)} ${String(row.failedStep)}`);
    }
    return row.phase === 'ready' ? row : null;
  });
  assert((ready.machineId ?? '').length > 0, 'the ready child names its machine');

  const copyDir = workspaceDirForChatroom(first.chatroomId, home, fleetConvexUrl);
  assert(existsSync(copyDir), 'the host copied the parent workspace');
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
  // The copy keeps the parent repository, so the child can run git actions.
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
  // The helper is written only when the daemon can read a host token. The proof
  // reads the token with the same environment the daemon uses, so the check
  // matches the create that actually ran.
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
    const child = await childPhase(client, sessionId, parentChatroomId, first.chatroomId);
    assert(
      child?.credentialWarning?.startsWith('gh-') === true,
      'the setup row names the missing host GitHub sign-in'
    );
  }

  // Editing the copy never changes the parent.
  writeFileSync(join(copyDir, 'tracked.txt'), 'base\nedited\nchild-only\n');
  assert(
    !(await readFile(join(fixtureDir, 'tracked.txt'), 'utf8')).includes('child-only'),
    'the child workspace is isolated from the parent'
  );

  const record = fleetRecordForChatroom(first.chatroomId);
  assert(record !== undefined, 'the fleet recorded the child machine');
  const exec = docker(['exec', record.id, 'cat', '/workspace/untracked.txt']);
  assert(exec.status === 0, 'the machine mounts the copied workspace at /workspace');
  assert(exec.stdout.includes('untracked'), 'the mount shows the copied file');
  // The image carries the tools the child needs for git work and gh auth.
  assert(docker(['exec', record.id, 'git', '--version']).status === 0, 'the image has git');
  assert(docker(['exec', record.id, 'gh', '--version']).status === 0, 'the image has gh');
  const credentialPath =
    record.authCredentialId === undefined
      ? ''
      : authCredentialPath(record.authCredentialId, home, fleetConvexUrl);
  const credential = credentialPath.length > 0 ? readFileSync(credentialPath, 'utf8').trim() : '';
  assert(credential.startsWith('crm_'), 'the host holds the machine credential');
  console.log('✅ the copied workspace is mounted, includes the edits and is isolated');

  // ── Backlog inheritance ──────────────────────────────────────────────────
  const itemId = (await client.mutation(api.backlog.createBacklogItem, {
    sessionId: sessionId as never,
    chatroomId: first.chatroomId as never,
    content: 'Proof item from the child',
    createdBy: 'user',
  })) as string;
  const stored = convexData('chatroom_backlog').find((row) => row['_id'] === itemId);
  assert(
    stored !== undefined && stored['chatroomId'] === parentChatroomId,
    'the item lives in the parent'
  );
  await client.mutation(api.backlog.markBacklogItemForReview, {
    sessionId: sessionId as never,
    chatroomId: parentChatroomId as never,
    itemId: itemId as never,
  });
  const fromChild = (await client.query(api.backlog.listBacklogItems, {
    sessionId: sessionId as never,
    chatroomId: first.chatroomId as never,
    statusFilter: 'pending_user_review',
  })) as { _id: string }[];
  assert(
    fromChild.some((item) => item._id === itemId),
    'the child reads the parent item'
  );
  assert(
    convexData('chatroom_backlog').every((row) => row['chatroomId'] !== first.chatroomId),
    'no backlog row stores the child id'
  );
  console.log('✅ the backlog read and write resolve to the parent');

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
    !existsSync(workspaceDirForChatroom(second.chatroomId, home, fleetConvexUrl)),
    'the failed copy left no temp folder'
  );
  const machinesAfterFailure = (await client.query(api.machines.getUserMachines, {
    sessionId: sessionId as never,
  })) as { machines: { machineId: string; type: string }[] };
  assert(
    machinesAfterFailure.machines.filter((machine) => machine.type === 'ephemeral').length === 1,
    'no second machine was left running'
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
  assert((secondReady.machineId ?? '').length > 0, 'the retried child names its machine');
  assert(
    (await children(client, sessionId, parentChatroomId)).filter(
      (row) => row.chatroomId === second.chatroomId
    ).length === 1,
    'the retry did not create a second child'
  );
  console.log('✅ a missing workspace fails cleanly and a retry reuses the same child');

  // ── Delete through the user path ─────────────────────────────────────────
  const firstRecord = fleetRecordForChatroom(first.chatroomId);
  assert(firstRecord !== undefined, 'the first child still has its fleet record');
  const deleteResult = (await client.mutation(api.chatrooms.deleteEphemeralChatroom, {
    sessionId: sessionId as never,
    chatroomId: first.chatroomId as never,
  })) as { status: string };
  assert(
    deleteResult.status === 'pending',
    `the delete waits for the host (got ${deleteResult.status})`
  );
  const deleting = await childPhase(client, sessionId, parentChatroomId, first.chatroomId);
  assert(
    deleting?.phase === 'deleting',
    `the child shows deleting (got ${String(deleting?.phase)})`
  );
  assert(
    convexData('chatroom_ephemeralSetups').some((row) => row['chatroomId'] === first.chatroomId),
    'the rows survive until the ack'
  );

  await waitFor(
    'the deleted child to disappear',
    async () =>
      (await childPhase(client, sessionId, parentChatroomId, first.chatroomId)) === null
        ? true
        : null,
    90_000
  );

  assert(docker(['inspect', firstRecord.id]).status !== 0, 'the container is gone');
  assert(fleetRecordForChatroom(first.chatroomId) === undefined, 'the fleet record is gone');
  assert(
    !existsSync(workspaceDirForChatroom(first.chatroomId, home, fleetConvexUrl)),
    'the temp folder is gone'
  );
  assert(
    !convexData('chatroom_ephemeralSetups').some((row) => row['chatroomId'] === first.chatroomId),
    'the setup row is gone'
  );
  let credentialRejected = false;
  try {
    await client.mutation(api.machines.register, {
      sessionId: credential as never,
      machineId: ready.machineId as string,
      hostname: 'proof-host',
      os: process.platform,
      availableHarnesses: ['opencode-sdk'],
    });
  } catch {
    credentialRejected = true;
  }
  assert(credentialRejected, 'the machine credential is rejected after the delete');
  console.log('✅ the user delete removed the container, record, temp folder and credential');

  // ── Parent delete leaves a missing-parent child that still deletes ───────
  deleteChatroomRowForProof(parentChatroomId);
  const orphan = await childPhase(client, sessionId, parentChatroomId, second.chatroomId);
  assert(orphan?.missingParent === true, 'the child reports a missing parent');
  assert(orphan.phase === 'ready' || orphan.phase === 'deleting', 'the child keeps its state');

  await client.mutation(api.chatrooms.deleteEphemeralChatroom, {
    sessionId: sessionId as never,
    chatroomId: second.chatroomId as never,
  });
  await waitFor(
    'the orphaned child to disappear',
    async () =>
      (await childPhase(client, sessionId, parentChatroomId, second.chatroomId)) === null
        ? true
        : null,
    90_000
  );
  assert(
    !existsSync(workspaceDirForChatroom(second.chatroomId, home, fleetConvexUrl)),
    'the second temp folder is gone'
  );
  console.log('✅ deleting the parent leaves a deletable missing-parent child');

  must(run(['ephemeral', 'daemon', 'stop']), 'final daemon stop');
  await rm(home, { recursive: true, force: true });
  await rm(fixtureRoot, { recursive: true, force: true });
  console.log('\nPASS: ephemeral chatroom proof');
}

main().catch(async (error: unknown) => {
  console.error(`\n❌ ${error instanceof Error ? error.message : String(error)}`);
  if (home.length > 0) {
    console.error(`\nFleet log:\n${logTail()}`);
    daemonStop();
    await rm(home, { recursive: true, force: true });
  }
  process.exit(1);
});
