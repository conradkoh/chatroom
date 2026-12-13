// fallow-ignore-file code-duplication complexity
/**
 * End-to-end proof for ephemeral machine authentication (slice 3).
 *
 * Run: pnpm --filter chatroom-cli proof:ephemeral-auth
 *
 * This proof needs the local Convex development deployment and Docker. It uses a
 * temporary HOME and an anonymous session, so it never touches the developer's
 * login or fleet. It proves:
 *
 * - create mints one credential and returns only after the in-machine daemon
 *   registered and marked the row online;
 * - the row carries `type: 'ephemeral'`, the fleet image and a creation time;
 * - the credential never appears in the container config or any command output;
 * - the host GitHub token arrives as one owner-only read-only mount and the
 *   container daemon exposes it as GH_TOKEN and GITHUB_TOKEN to its children;
 * - exactly one capability and one status row exist for the machine id;
 * - a container restart keeps one row and the machine returns online;
 * - delete removes the row, writes a user tombstone, removes the GitHub token
 *   file and revokes the credential;
 * - replaying the old credential is rejected.
 */

import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { api } from '@workspace/backend/convex/_generated/api.js';
import { ConvexHttpClient } from 'convex/browser';

import { fleetImageRef } from '../src/daemon/ephemeral/image.js';
import {
  GITHUB_TOKEN_MOUNT_PATH,
  credentialsDir as fleetCredentialsDir,
  logPath,
} from '../src/daemon/ephemeral/paths.js';
import { getVersion } from '../src/version.js';

const cliRoot = join(import.meta.dir, '..');
const repoRoot = join(cliRoot, '..', '..');
const backendDir = join(repoRoot, 'services', 'backend');
const entry = join(cliRoot, 'dist', 'index.js');
// Resolve the real interpreter before a temporary HOME hides the mise shim.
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

interface MachineRow {
  machineId: string;
  type: 'registered' | 'ephemeral';
  fleet?: { image: string; createdAt: number };
}

let cliEnv: NodeJS.ProcessEnv = process.env;
let home = '';
let fleetConvexUrl = '';
const allOutput: string[] = [];
const secrets: string[] = [];
/** A known token printed by a proof-only `gh` shim. Never the developer's token. */
const proofGitHubToken = `ghp_proof_${randomUUID().replace(/-/g, '')}`;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
}

function truncate(text: string, limit = 2_000): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}…`;
}

function must(result: Result, label: string): Result {
  allOutput.push(result.stdout, result.stderr);
  assert(
    result.status === 0,
    `${label} exited ${String(result.status)}\nstdout:\n${truncate(result.stdout)}\nstderr:\n${truncate(result.stderr)}`
  );
  return result;
}

function record(result: Result): Result {
  allOutput.push(result.stdout, result.stderr);
  return result;
}

function run(args: string[], env: NodeJS.ProcessEnv = cliEnv): Result {
  return record(
    spawnSyncResult(
      spawnSync(nodeBinary, [entry, ...args], {
        encoding: 'utf8',
        env,
      })
    )
  );
}

function spawnSyncResult(result: {
  status: number | null;
  stdout: string | null;
  stderr: string | null;
}): Result {
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function docker(args: string[]): Result {
  return record(spawnSyncResult(spawnSync('docker', args, { encoding: 'utf8' })));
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
  // Always rebuild: a stale bundle would run the old host code.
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

/**
 * Write a proof-only `gh` shim and return the PATH that reaches it. It prints a
 * known token, so the proof never depends on the developer's GitHub login and
 * never reads the real token.
 */
async function writeFakeGh(): Promise<string> {
  const binDir = join(home, 'bin');
  await mkdir(binDir, { recursive: true, mode: 0o700 });
  const path = join(binDir, 'gh');
  writeFileSync(path, `#!/bin/sh\nprintf '%s\\n' '${proofGitHubToken}'\n`, { mode: 0o755 });
  return `${binDir}:${process.env['PATH'] ?? ''}`;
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
      deviceName: 'proof-ephemeral-auth',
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

async function machines(client: ConvexHttpClient, sessionId: string): Promise<MachineRow[]> {
  const result = await client.query(api.machines.getUserMachines, {
    sessionId: sessionId as never,
  });
  return result.machines as MachineRow[];
}

async function waitFor<T>(
  label: string,
  fn: () => Promise<T | null>,
  timeoutMs = 90_000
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

async function waitForRow(
  client: ConvexHttpClient,
  sessionId: string,
  machineId: string
): Promise<MachineRow> {
  return await waitFor(`the row for ${machineId}`, async () => {
    const rows = await machines(client, sessionId);
    return rows.find((row) => row.machineId === machineId) ?? null;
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

async function waitForOnline(
  client: ConvexHttpClient,
  sessionId: string,
  machineId: string
): Promise<void> {
  await waitFor(`the machine ${machineId} to be online`, async () => {
    const status = await client.query(api.machines.getDaemonStatus, {
      sessionId: sessionId as never,
      machineId,
    });
    return status.connected ? true : null;
  });
}

interface CreateOutput {
  machineId: string;
  runtimeId: string;
  state: string;
}

function createMachine(): CreateOutput {
  const result = must(run(['ephemeral', 'machine', 'create', '--format=json']), 'machine create');
  const parsed = parseJson(result.stdout, 'machine create') as Partial<CreateOutput>;
  assert(
    typeof parsed.machineId === 'string' && parsed.machineId.length > 0,
    'create printed a machineId'
  );
  assert(
    typeof parsed.runtimeId === 'string' && parsed.runtimeId.length > 0,
    'create printed a runtimeId'
  );
  assert(parsed.state === 'running', 'create printed state running');
  return parsed as CreateOutput;
}

function daemonStop(): void {
  run(['ephemeral', 'daemon', 'stop']);
}

function logTail(): string {
  const path = logPath(home, fleetConvexUrl);
  if (!existsSync(path)) return '(no fleet log)';
  return truncate(readFileSync(path, 'utf8'));
}

/** Read the minted token from the host credential files, not from output. */
function readMintedCredential(): string {
  const dir = fleetCredentialsDir(home, fleetConvexUrl);
  assert(existsSync(dir), 'the fleet credentials directory exists');
  for (const name of readdirSync(dir)) {
    const value = readFileSync(join(dir, name), 'utf8').trim();
    if (value.startsWith('crm_')) return value;
  }
  throw new Error('No minted machine credential file exists');
}

function assertCredentialAbsent(value: string, label: string): void {
  assert(!value.includes('crm_'), `${label} contains a machine credential`);
}

// fallow-ignore-next-line complexity
async function main(): Promise<void> {
  const convexUrl = resolveLocalConvexUrl();
  fleetConvexUrl = convexUrl;
  console.log(`Local Convex: ${convexUrl}`);
  const image = ensureBuildAndImage();

  home = await mkdtemp(join(tmpdir(), 'chatroom-proof-auth-'));
  const proofPath = await writeFakeGh();
  cliEnv = { ...process.env, HOME: home, CHATROOM_CONVEX_URL: convexUrl, PATH: proofPath };
  secrets.push(proofGitHubToken);

  const sessionId = await createSession(convexUrl);
  await writeAuthFile(convexUrl, sessionId);
  const client = new ConvexHttpClient(convexUrl);
  console.log(`Temporary HOME: ${home}`);

  daemonStop();
  must(run(['ephemeral', 'daemon', 'start']), 'daemon start');
  console.log('✅ the fleet daemon started with a stored session');

  // ── Create and register ─────────────────────────────────────────────────
  const created = createMachine();
  const credential = readMintedCredential();
  secrets.push(credential);
  console.log(`✅ create returned after the daemon started (${created.machineId})`);

  const row = await waitForRow(client, sessionId, created.machineId);
  assert(row.type === 'ephemeral', 'the row has type ephemeral');
  assert(row.fleet?.image === image, 'the row carries the fleet image');
  assert((row.fleet?.createdAt ?? 0) > 0, 'the row carries a creation time');
  const rows = await machines(client, sessionId);
  assert(
    rows.filter((candidate) => candidate.machineId === created.machineId).length === 1,
    'exactly one row holds the machine id'
  );
  await waitForOnline(client, sessionId, created.machineId);
  console.log('✅ one ephemeral row exists and the machine is online');

  const capabilityRows = rowsFor('chatroom_machineCapabilities', created.machineId);
  assert(capabilityRows.length === 1, 'exactly one capability row exists');
  const statusRows = rowsFor('chatroom_machineStatus', created.machineId);
  assert(statusRows.length === 1, 'exactly one status row exists');
  assert(statusRows[0]?.['status'] === 'online', 'the status row reads online');
  console.log('✅ the machine reports capabilities and an online status');

  // ── The credential never reaches the container config ───────────────────
  const inspected = docker(['inspect', created.runtimeId]);
  assert(inspected.status === 0, 'docker inspect succeeds');
  assertCredentialAbsent(inspected.stdout, 'the container config');
  assert(
    !inspected.stdout.includes(proofGitHubToken),
    'the container config does not contain the GitHub token'
  );
  interface InspectMount {
    Source?: string;
    Destination?: string;
    RW?: boolean;
  }
  const inspect = parseJson(inspected.stdout, 'docker inspect') as {
    Config?: { Env?: string[] };
    Mounts?: InspectMount[];
  }[];
  const envJson = JSON.stringify(inspect[0]?.Config?.Env ?? []);
  assertCredentialAbsent(envJson, 'the container environment');
  console.log('✅ the credential is absent from the container config and environment');

  // ── The GitHub token arrives as one read-only owner-only file ───────────
  const githubMount = (inspect[0]?.Mounts ?? []).find(
    (mount) => mount.Destination === GITHUB_TOKEN_MOUNT_PATH
  );
  assert(githubMount !== undefined, 'the GitHub token file is mounted');
  assert(githubMount.RW === false, 'the GitHub token mount is read-only');
  const githubSource = githubMount.Source ?? '';
  assert(githubSource.length > 0 && existsSync(githubSource), 'the GitHub token source exists');
  assert(
    (statSync(githubSource).mode & 0o777).toString(8) === '600',
    'the GitHub token source is owner-only'
  );
  const containerEnv = inspect[0]?.Config?.Env ?? [];
  assert(
    containerEnv.includes(`CHATROOM_GITHUB_TOKEN_FILE=${GITHUB_TOKEN_MOUNT_PATH}`),
    'the container environment names the token file path'
  );
  assert(
    !containerEnv.some((entry) => entry.includes(proofGitHubToken)),
    'the GitHub token is not an environment value'
  );
  console.log('✅ the GitHub token is one owner-only read-only mount, not an environment value');

  const logs = docker(['logs', created.runtimeId]);
  assert(logs.status === 0, 'docker logs succeeds');
  const logText = `${logs.stdout}\n${logs.stderr}`;
  assert(
    logText.includes('Child processes inherit GH_TOKEN and GITHUB_TOKEN'),
    'the daemon reports that child processes inherit both GitHub variables'
  );
  assert(!logText.includes(proofGitHubToken), 'the daemon logs no GitHub token value');
  console.log('✅ the daemon exposes GH_TOKEN and GITHUB_TOKEN to child processes');

  // ── Restart keeps one row and returns online ────────────────────────────
  const restarted = docker(['restart', created.runtimeId]);
  assert(restarted.status === 0, 'docker restart succeeds');
  await waitForOnline(client, sessionId, created.machineId);
  const afterRestart = await machines(client, sessionId);
  assert(
    afterRestart.filter((candidate) => candidate.machineId === created.machineId).length === 1,
    'a restart keeps exactly one row'
  );
  console.log('✅ a container restart keeps one row and the machine returns online');

  // ── Delete revokes the credential ───────────────────────────────────────
  must(
    run(['ephemeral', 'machine', 'delete', '--machine-id', created.machineId]),
    'machine delete'
  );
  const credentialsDir = fleetCredentialsDir(home, fleetConvexUrl);
  const remainingFiles = existsSync(credentialsDir) ? readdirSync(credentialsDir) : [];
  assert(
    !remainingFiles.some((name) => name.endsWith('.github-token')),
    'delete removes the host GitHub token file'
  );
  console.log('✅ delete removed the host GitHub token file');
  await waitForNoRow(client, sessionId, created.machineId);
  const tombstones = rowsFor('chatroom_machineDeletions', created.machineId);
  assert(
    tombstones.some((entry) => entry['initiatedBy'] === 'user'),
    'the tombstone records initiatedBy user'
  );
  console.log('✅ delete removed the row and wrote a user tombstone');

  const replay = await client
    .mutation(api.machines.register, {
      sessionId: credential as never,
      machineId: created.machineId,
      hostname: 'ephemeral-replay',
      os: 'linux',
      availableHarnesses: [],
    })
    .then(() => null)
    .catch((error: unknown) => error as { data?: { code?: string } });
  assert(replay !== null, 'the revoked credential is rejected');
  assert(
    replay.data?.code === 'NOT_AUTHENTICATED',
    `the replay failure is NOT_AUTHENTICATED (got ${String(replay.data?.code)})`
  );
  console.log('✅ replaying the old credential is rejected');

  const remaining = (await machines(client, sessionId)).filter(
    (entry) => entry.type === 'ephemeral'
  );
  assert(remaining.length === 0, 'no ephemeral row remains for the proof user');

  for (const secret of secrets) {
    assert(
      !allOutput.join('\n').includes(secret),
      'a command output contains a credential or token value'
    );
  }
  console.log('✅ no command output contains the credential or the GitHub token');

  must(run(['ephemeral', 'daemon', 'stop']), 'final daemon stop');
  await rm(home, { recursive: true, force: true });
  console.log('\nPASS: ephemeral machine authentication proof');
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
