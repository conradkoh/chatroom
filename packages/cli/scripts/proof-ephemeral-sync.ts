// fallow-ignore-file code-duplication complexity
/**
 * End-to-end proof for the ephemeral machine mirror (slice 2).
 *
 * Run: pnpm --filter chatroom-cli proof:ephemeral-sync
 *
 * This proof needs the local Convex development deployment and Docker. It
 * uses a temporary HOME and an anonymous session, so it never touches the
 * developer's real login or fleet. It proves:
 *
 * - a create reaches the backend as exactly one ephemeral row;
 * - the row carries the running state, the image and the host creation time;
 * - no capability, status or liveness row exists for the machine;
 * - a daemon restart keeps the row and advances the sync time;
 * - a daemon stop mirrors the stopped state;
 * - a delete removes the row and writes a user tombstone;
 * - a delete with no daemon queues an outbox entry that the next daemon boot
 *   drains.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { api } from '@workspace/backend/convex/_generated/api.js';
import { ConvexHttpClient } from 'convex/browser';

import { fleetImageRef } from '../src/daemon/ephemeral/image.js';
import { getVersion } from '../src/version.js';

const cliRoot = join(import.meta.dir, '..');
const repoRoot = join(cliRoot, '..', '..');
const backendDir = join(repoRoot, 'services', 'backend');
const entry = join(cliRoot, 'dist', 'index.js');
const nodeBinary = process.env['CHATROOM_NODE_BIN'] ?? 'node';

interface Result {
  status: number | null;
  stdout: string;
  stderr: string;
}

interface MachineRow {
  machineId: string;
  type: 'registered' | 'ephemeral';
  fleet?: { state: 'running' | 'stopped'; image: string; createdAt: number; syncedAt: number };
}

let cliEnv: NodeJS.ProcessEnv = process.env;
let home = '';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
}

function truncate(text: string, limit = 2_000): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}…`;
}

function must(result: Result, label: string): Result {
  assert(
    result.status === 0,
    `${label} exited ${String(result.status)}\nstdout:\n${truncate(result.stdout)}\nstderr:\n${truncate(result.stderr)}`
  );
  return result;
}

function run(args: string[], env: NodeJS.ProcessEnv = cliEnv): Result {
  const result = spawnSync(nodeBinary, [entry, ...args], {
    encoding: 'utf8',
    env,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

function docker(args: string[]): Result {
  const result = spawnSync('docker', args, { encoding: 'utf8' });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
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

/** Resolve the local development deployment from the repo config or `CONVEX_URL`. */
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
  // Always rebuild: a stale bundle would run the old daemon without the mirror.
  console.log('Building the CLI bundle...');
  const built = spawnSync('bun', ['run', 'build'], { cwd: cliRoot, stdio: 'inherit' });
  assert(built.status === 0, 'CLI build failed');

  const image = fleetImageRef(getVersion());
  if (docker(['image', 'inspect', image]).status !== 0) {
    console.log(`Building ${image}...`);
    const imageBuild = spawnSync('bun', ['run', 'scripts/build-ephemeral-image.ts'], {
      cwd: cliRoot,
      stdio: 'inherit',
    });
    assert(imageBuild.status === 0, 'image build failed');
  }
  return image;
}

/** Write a temporary auth file for the anonymous session. */
async function writeAuthFile(convexUrl: string, sessionId: string): Promise<void> {
  const dir = join(home, '.chatroom');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const auth = {
    version: 2,
    sessions: {
      [convexUrl]: { sessionId, createdAt: new Date().toISOString() },
    },
  };
  writeFileSync(
    join(dir, 'auth.jsonc'),
    `// Temporary proof session\n${JSON.stringify(auth, null, 2)}\n`,
    {
      mode: 0o600,
    }
  );
}

async function createSession(convexUrl: string): Promise<string> {
  const sessionId = `proof-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const client = new ConvexHttpClient(convexUrl);
  try {
    await client.mutation(api.auth.loginAnon, { sessionId: sessionId as never });
  } catch (error) {
    throw new Error(
      `loginAnon failed; is the local deployment running with self signup?\n${(error as Error).message}`
    );
  }
  return sessionId;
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

function rowsFor(table: string, machineId: string): Record<string, unknown>[] {
  return convexData(table).filter((row) => row['machineId'] === machineId);
}

async function machines(client: ConvexHttpClient, sessionId: string): Promise<MachineRow[]> {
  const result = await client.query(api.machines.getUserMachines, {
    sessionId: sessionId as never,
  });
  return result.machines as MachineRow[];
}

async function waitFor<T>(
  label: string,
  fn: () => Promise<T | null>,
  timeoutMs = 30_000
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value !== null) return value;
    if (Date.now() > deadline)
      throw new Error(`Timed out after ${timeoutMs} ms waiting for ${label}`);
    await delay(250);
  }
}

async function waitForRow(
  client: ConvexHttpClient,
  sessionId: string,
  machineId: string
): Promise<MachineRow> {
  return await waitFor(`the mirrored row for ${machineId}`, async () => {
    const rows = await machines(client, sessionId);
    return rows.find((row) => row.machineId === machineId) ?? null;
  });
}

async function waitForNoRow(
  client: ConvexHttpClient,
  sessionId: string,
  machineId: string
): Promise<void> {
  await waitFor(`the mirrored row for ${machineId} to disappear`, async () => {
    const rows = await machines(client, sessionId);
    return rows.some((row) => row.machineId === machineId) ? null : true;
  });
}

function createMachine(): string {
  const result = must(run(['ephemeral', 'machine', 'create', '--format=json']), 'machine create');
  const parsed = parseJson(result.stdout, 'machine create') as { machineId?: string };
  assert(
    typeof parsed.machineId === 'string' && parsed.machineId.length > 0,
    'create printed a machineId'
  );
  return parsed.machineId;
}

function daemonStop(): void {
  run(['ephemeral', 'daemon', 'stop']);
}

function logTail(): string {
  const path = join(home, '.chatroom', 'fleet', 'fleet.log');
  if (!existsSync(path)) return '(no fleet log)';
  return truncate(readFileSync(path, 'utf8'));
}

// fallow-ignore-next-line complexity
async function main(): Promise<void> {
  const convexUrl = resolveLocalConvexUrl();
  console.log(`Local Convex: ${convexUrl}`);
  const image = ensureBuildAndImage();

  home = await mkdtemp(join(tmpdir(), 'chatroom-proof-sync-'));
  cliEnv = { ...process.env, HOME: home, CHATROOM_CONVEX_URL: convexUrl };

  const sessionId = await createSession(convexUrl);
  await writeAuthFile(convexUrl, sessionId);
  const client = new ConvexHttpClient(convexUrl);
  console.log(`Temporary HOME: ${home}`);

  daemonStop();
  must(run(['ephemeral', 'daemon', 'start']), 'daemon start');
  console.log('✅ the fleet daemon started with a stored session');

  // ── Create and mirror ───────────────────────────────────────────────────
  const machineId = createMachine();
  const created = await waitForRow(client, sessionId, machineId);
  assert(created.type === 'ephemeral', 'the mirrored row has type ephemeral');
  assert(created.fleet?.state === 'running', 'the mirrored row is running');
  assert(created.fleet.image === image, 'the mirrored row carries the fleet image');
  assert(created.fleet.createdAt > 0, 'the mirrored row carries a host creation time');
  assert(created.fleet.syncedAt > 0, 'the mirrored row carries a sync time');
  const rows = await machines(client, sessionId);
  assert(
    rows.filter((row) => row.machineId === machineId).length === 1,
    'exactly one row holds the machine id'
  );
  console.log(`✅ create mirrored one running ephemeral row (${machineId})`);

  for (const table of [
    'chatroom_machineCapabilities',
    'chatroom_machineStatus',
    'chatroom_machineLiveness',
  ]) {
    assert(rowsFor(table, machineId).length === 0, `no ${table} row exists for the machine`);
  }
  console.log('✅ no capability, status or liveness row exists');

  // ── Restart and stopped state ───────────────────────────────────────────
  const firstSync = created.fleet.syncedAt;
  must(run(['ephemeral', 'daemon', 'stop']), 'daemon stop');
  must(run(['ephemeral', 'daemon', 'start']), 'daemon start after stop');
  const stopped = await waitFor('the stopped row to sync', async () => {
    const rowsNow = await machines(client, sessionId);
    const row = rowsNow.find((candidate) => candidate.machineId === machineId);
    return row?.fleet !== undefined && row.fleet.syncedAt > firstSync ? row : null;
  });
  assert(stopped.fleet?.state === 'stopped', 'the daemon stop mirrored the stopped state');
  assert(stopped.fleet.syncedAt > firstSync, 'the restart advanced the sync time');
  console.log('✅ a daemon restart kept the row, mirrored stopped and advanced the sync time');

  // ── Delete with a live daemon ───────────────────────────────────────────
  must(run(['ephemeral', 'machine', 'delete', '--machine-id', machineId]), 'machine delete');
  await waitForNoRow(client, sessionId, machineId);
  const tombstones = rowsFor('chatroom_machineDeletions', machineId);
  assert(tombstones.length > 0, 'a deletion tombstone exists for the machine');
  assert(
    tombstones.some((row) => row['initiatedBy'] === 'user'),
    'the tombstone records initiatedBy user'
  );
  console.log('✅ delete removed the row and wrote a user tombstone');

  // ── Delete with no daemon drains on the next boot ───────────────────────
  const localId = createMachine();
  await waitForRow(client, sessionId, localId);
  must(run(['ephemeral', 'daemon', 'stop']), 'daemon stop before the local delete');
  must(run(['ephemeral', 'machine', 'delete', '--machine-id', localId]), 'local machine delete');
  const outboxFile = join(home, '.chatroom', 'fleet', 'outbox', `${localId}.json`);
  assert(existsSync(outboxFile), 'the local delete queued an outbox entry');
  must(run(['ephemeral', 'daemon', 'start']), 'daemon start after the local delete');
  await waitForNoRow(client, sessionId, localId);
  assert(!existsSync(outboxFile), 'the boot drain removed the outbox entry');
  console.log('✅ a delete with no daemon queued an entry that the next boot drained');

  // ── Delete with the backend down reports a pending mirror ───────────────
  const offlineId = createMachine();
  await waitForRow(client, sessionId, offlineId);
  must(run(['ephemeral', 'daemon', 'stop']), 'daemon stop before the backend-down delete');
  const downEnv = { ...cliEnv, CHATROOM_CONVEX_URL: 'http://127.0.0.1:1' };
  const downDelete = must(
    run(['ephemeral', 'machine', 'delete', '--machine-id', offlineId], downEnv),
    'backend-down machine delete'
  );
  assert(
    downDelete.stdout.includes('Mirror: pending'),
    `the backend-down delete reports a pending mirror\nstdout:\n${truncate(downDelete.stdout)}`
  );
  console.log('✅ a backend-down delete exits 0 and reports the mirror as pending');

  // The row reached the backend before the backend-down delete; remove it with
  // the reachable client so the final empty-fleet assertion holds.
  await client.mutation(api.machines.deleteEphemeralMachine, {
    sessionId: sessionId as never,
    machineId: offlineId,
  });

  must(run(['ephemeral', 'daemon', 'stop']), 'final daemon stop');

  const remaining = (await machines(client, sessionId)).filter((row) => row.type === 'ephemeral');
  assert(remaining.length === 0, 'no ephemeral row remains for the proof user');
  console.log('✅ no ephemeral row remains');

  await rm(home, { recursive: true, force: true });
  console.log('\nPASS: ephemeral machine mirror proof');
}

main().catch((error: unknown) => {
  console.error(`\n❌ ${error instanceof Error ? error.message : String(error)}`);
  if (home.length > 0) {
    console.error(`\nFleet log:\n${logTail()}`);
    daemonStop();
    void rm(home, { recursive: true, force: true });
  }
  process.exit(1);
});
