// fallow-ignore-file code-duplication complexity
/**
 * End-to-end proof for a backend-triggered ephemeral start (slice 4).
 *
 * Run: pnpm --filter chatroom-cli proof:ephemeral-start-request
 *
 * This proof needs the local Convex development deployment and Docker. It uses
 * a temporary HOME and an anonymous session, so it never touches the
 * developer's login or fleet. It proves:
 *
 * - one request through all six steps to `ready`, with one machine row;
 * - a second call with the same key returns the same request and one machine;
 * - an `image-unavailable` failure carries the exact copy and no machine row;
 * - no collected output or request row contains a `crm_` credential;
 * - machine delete removes the machine's request rows.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { api } from '@workspace/backend/convex/_generated/api.js';
import { EPHEMERAL_START_ERROR_MESSAGES } from '@workspace/backend/src/domain/entities/ephemeral-start.js';
import { ConvexHttpClient } from 'convex/browser';

import { fleetImageRef } from '../src/daemon/ephemeral/image.js';
import { logPath, socketPath } from '../src/daemon/ephemeral/paths.js';
import { getVersion } from '../src/version.js';

const cliRoot = join(import.meta.dir, '..');
const backendDir = join(cliRoot, '..', '..', 'services', 'backend');
const entry = join(cliRoot, 'dist', 'index.js');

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

interface StartRow {
  _id: string;
  status: 'queued' | 'claimed' | 'running' | 'ready' | 'failed' | 'timed_out';
  steps: { id: string; state: string }[];
  attemptCount: number;
  hostName?: string;
  machineId?: string;
  completedAt?: number;
  errorCategory?: string;
  failedStep?: string;
  errorMessage?: string;
}

interface MachineRow {
  machineId: string;
  type: 'registered' | 'ephemeral';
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
  return record(
    spawnResult(
      spawnSync(nodeBinary, [entry, ...args], {
        encoding: 'utf8',
        env,
      })
    )
  );
}

function docker(args: string[]): Result {
  return record(spawnResult(spawnSync('docker', args, { encoding: 'utf8' })));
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
    sessions: {
      [convexUrl]: { sessionId, createdAt: new Date().toISOString() },
    },
  };
  writeFileSync(
    join(dir, 'auth.jsonc'),
    `// Temporary proof session\n${JSON.stringify(auth, null, 2)}\n`,
    { mode: 0o600 }
  );
}

/**
 * Create one CLI session through the browser approval flow, so the host can
 * mint a machine credential. `loginAnon` alone creates a web session, which the
 * mint deliberately refuses.
 */
async function createSession(convexUrl: string): Promise<string> {
  const webSessionId = `proof-web-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const client = new ConvexHttpClient(convexUrl);
  try {
    await client.mutation(api.auth.loginAnon, { sessionId: webSessionId as never });
    const request = await client.mutation(api.cliAuth.createAuthRequest, {
      deviceName: 'proof-ephemeral-start',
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

function rowsFor(table: string, machineId: string): Record<string, unknown>[] {
  return convexData(table).filter((row) => row['machineId'] === machineId);
}

async function startRow(
  client: ConvexHttpClient,
  sessionId: string,
  requestId: string
): Promise<StartRow | null> {
  return (await client.query(api.ephemeralStarts.get, {
    sessionId: sessionId as never,
    requestId: requestId as never,
  })) as StartRow | null;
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
  timeoutMs = 240_000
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

async function waitForTerminal(
  client: ConvexHttpClient,
  sessionId: string,
  requestId: string
): Promise<StartRow> {
  return await waitFor(`request ${requestId} to finish`, async () => {
    const row = await startRow(client, sessionId, requestId);
    if (row === null) return null;
    return ['ready', 'failed', 'timed_out'].includes(row.status) ? row : null;
  });
}

async function waitForNoRow(
  client: ConvexHttpClient,
  sessionId: string,
  machineId: string
): Promise<void> {
  await waitFor(`the row for ${machineId} to disappear`, async () => {
    const rows = await machines(client, sessionId);
    return rows.some((row) => row.machineId === machineId) ? null : true;
  });
}

function daemonStop(): void {
  run(['ephemeral', 'daemon', 'stop']);
}

function logTail(): string {
  const path = logPath(home, fleetConvexUrl);
  if (!existsSync(path)) return '(no fleet log)';
  return truncate(readFileSync(path, 'utf8'));
}

function assertNoCredential(value: string, label: string): void {
  assert(!value.includes('crm_'), `${label} contains a machine credential`);
}

// fallow-ignore-next-line complexity
async function main(): Promise<void> {
  const convexUrl = resolveLocalConvexUrl();
  fleetConvexUrl = convexUrl;
  console.log(`Local Convex: ${convexUrl}`);
  const image = ensureBuildAndImage();

  home = await mkdtemp(join(tmpdir(), 'chatroom-proof-start-'));
  cliEnv = { ...process.env, HOME: home, CHATROOM_CONVEX_URL: convexUrl };
  const sessionId = await createSession(convexUrl);
  await writeAuthFile(convexUrl, sessionId);
  const client = new ConvexHttpClient(convexUrl);
  console.log(`Temporary HOME: ${home}`);

  daemonStop();
  must(run(['ephemeral', 'daemon', 'start']), 'daemon start');
  assert(existsSync(socketPath(home, fleetConvexUrl)), 'the fleet daemon opened its socket');
  console.log('✅ the fleet daemon started with a stored session');

  // ── One request through all six steps ───────────────────────────────────
  const first = await client.mutation(api.ephemeralStarts.request, {
    sessionId: sessionId as never,
    idempotencyKey: 'proof-1',
  });
  const queued = await startRow(client, sessionId, first.requestId);
  assert(queued !== null, 'the request row exists');
  assert(queued.status === 'queued', `the new request is queued (got ${queued.status})`);
  assert(queued.steps.length === 6, 'the new request has six steps');
  assert(
    queued.steps.every((step) => step.state === 'pending'),
    'every new step is pending'
  );
  console.log('✅ one call queued one request with six pending steps');

  const ready = await waitForTerminal(client, sessionId, first.requestId);
  assert(ready.status === 'ready', `the request is ready (got ${ready.status})`);
  assert(
    ready.steps.map((step) => step.id).join(',') ===
      'claim-host,prepare-image,deliver-credentials,create-machine,open-channel,register-daemon',
    'the six steps are reported in order'
  );
  assert(
    ready.steps.every((step) => step.state === 'succeeded'),
    'every step succeeded'
  );
  assert(ready.attemptCount === 1, `the request was claimed once (got ${ready.attemptCount})`);
  assert((ready.hostName ?? '').length > 0, 'the request names its host');
  assert((ready.machineId ?? '').length > 0, 'the request names its machine');
  assert((ready.completedAt ?? 0) > 0, 'the request records its completion time');
  const machineId = ready.machineId as string;

  const rows = await machines(client, sessionId);
  const machineRows = rows.filter((row) => row.machineId === machineId);
  assert(machineRows.length === 1, 'exactly one machine row holds the machine id');
  assert(machineRows[0].type === 'ephemeral', 'the machine row is ephemeral');
  console.log('✅ all six steps succeeded and one ephemeral machine row exists');

  // ── Idempotency ──────────────────────────────────────────────────────────
  const repeated = await client.mutation(api.ephemeralStarts.request, {
    sessionId: sessionId as never,
    idempotencyKey: 'proof-1',
  });
  assert(repeated.requestId === first.requestId, 'the repeated key returns the first request');
  const afterRepeat = await machines(client, sessionId);
  assert(
    afterRepeat.filter((row) => row.machineId === machineId).length === 1,
    'the repeated key created no second machine'
  );
  console.log('✅ the same key returns the same request and one machine');

  // ── The CLI create path is unchanged and writes no request row ───────────
  const requestsBefore = convexData('chatroom_ephemeralStartRequests').length;
  const created = must(run(['ephemeral', 'machine', 'create', '--format=json']), 'machine create');
  const createView = parseJson(created.stdout, 'machine create') as {
    machineId?: unknown;
    runtimeId?: unknown;
    state?: unknown;
  };
  assert(
    typeof createView.machineId === 'string' && createView.machineId.length > 0,
    'the CLI create printed a machineId'
  );
  assert(
    typeof createView.runtimeId === 'string' && createView.runtimeId.length > 0,
    'the CLI create printed a runtimeId'
  );
  assert(createView.state === 'running', 'the CLI create printed state running');
  const requestsAfter = convexData('chatroom_ephemeralStartRequests').length;
  assert(
    requestsAfter === requestsBefore,
    `the CLI create wrote no request row (${String(requestsBefore)} -> ${String(requestsAfter)})`
  );
  const cliMachineId = createView.machineId as string;
  must(
    run(['ephemeral', 'machine', 'delete', '--machine-id', cliMachineId]),
    'delete the CLI-created machine'
  );
  await waitForNoRow(client, sessionId, cliMachineId);
  console.log('✅ the CLI create path returns after registration and writes no request row');

  // ── Failure path: image unavailable ──────────────────────────────────────
  const backupTag = `chatroom-ephemeral:proof-backup-${process.pid}`;
  must(docker(['tag', image, backupTag]), 'tag the fleet image backup');
  let failure: StartRow | null = null;
  try {
    must(docker(['rmi', image]), 'untag the fleet image');
    const second = await client.mutation(api.ephemeralStarts.request, {
      sessionId: sessionId as never,
      idempotencyKey: 'proof-2',
    });
    failure = await waitForTerminal(client, sessionId, second.requestId);
  } finally {
    docker(['tag', backupTag, image]);
    docker(['rmi', backupTag]);
  }

  assert(failure !== null, 'the failure request finished');
  assert(failure.status === 'failed', `the failure request failed (got ${failure.status})`);
  assert(
    failure.errorCategory === 'image-unavailable',
    `the failure category is image-unavailable (got ${String(failure.errorCategory)})`
  );
  assert(
    failure.failedStep === 'prepare-image',
    `the failed step is prepare-image (got ${String(failure.failedStep)})`
  );
  assert(
    failure.errorMessage === EPHEMERAL_START_ERROR_MESSAGES['image-unavailable'],
    `the failure carries the exact copy (got ${String(failure.errorMessage)})`
  );
  assert(failure.machineId === undefined, 'the failed request records no machine id');
  const afterFailure = await machines(client, sessionId);
  assert(
    afterFailure.filter((row) => row.machineId === machineId).length === 1,
    'the failed request created no second machine'
  );
  must(docker(['inspect', image]), 'the fleet image is restored');
  console.log('✅ an image-unavailable failure carries the exact copy and no new machine');

  // ── No credential reaches output or a request row ────────────────────────
  assertNoCredential(allOutput.join('\n'), 'the proof output');
  for (const row of convexData('chatroom_ephemeralStartRequests')) {
    assertNoCredential(JSON.stringify(row), 'a request row');
  }
  console.log('✅ no output or request row contains a crm_ credential');

  // ── Delete removes the start history ─────────────────────────────────────
  must(run(['ephemeral', 'machine', 'delete', '--machine-id', machineId]), 'machine delete');
  await waitForNoRow(client, sessionId, machineId);
  await waitFor('the machine start requests to disappear', async () => {
    const value = await startRow(client, sessionId, first.requestId);
    return value === null ? true : null;
  });
  assert(
    rowsFor('chatroom_ephemeralStartRequests', machineId).length === 0,
    'machine delete removed every request row for the machine'
  );
  console.log('✅ machine delete removed the machine and its start request');

  must(run(['ephemeral', 'daemon', 'stop']), 'final daemon stop');
  await rm(home, { recursive: true, force: true });
  console.log('\nPASS: backend-triggered ephemeral start proof');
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
