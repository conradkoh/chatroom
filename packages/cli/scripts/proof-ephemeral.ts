// fallow-ignore-file code-duplication
/**
 * End-to-end proof for the ephemeral machine fleet.
 *
 * Run: pnpm --filter chatroom-cli proof:ephemeral
 *
 * This is the primary slice gate. It runs the built CLI as real subprocesses
 * and exercises the real `AF_UNIX` channel, the real Docker exec leg and real
 * machines. It asserts the PRD experiment success condition:
 *
 * - two parallel creates, both confirmed by a handshake;
 * - JSON list contains both ids exactly once;
 * - ping returns a version and a round trip on both;
 * - delete leaves an empty fleet;
 * - daemon stop/start reports leftovers as stopped, a hard kill reports them
 *   as orphaned, and both still delete;
 * - no command output contains a credential value or a network port;
 * - the four legacy breakout containers are unchanged.
 *
 * The proof uses a temporary HOME and a CLI session for the local Convex
 * development deployment, so it needs the local backend and never touches the
 * developer's login or fleet state.
 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { api } from '@workspace/backend/convex/_generated/api.js';
import { ConvexHttpClient } from 'convex/browser';

import { fleetImageRef } from '../src/daemon/ephemeral/image.js';
import {
  credentialsDir as fleetCredentialsDir,
  pidPath,
  statePath,
} from '../src/daemon/ephemeral/paths.js';

const cliRoot = join(import.meta.dir, '..');
const repoRoot = join(cliRoot, '..', '..');
const backendDir = join(repoRoot, 'services', 'backend');
const entry = join(cliRoot, 'dist', 'index.js');
// The built bundle uses node:sqlite through @cursor/sdk; Bun cannot resolve it.
// Resolve the real interpreter before a temporary HOME hides the mise shim.
// fallow-ignore-next-line complexity
function resolveNodeBinary(): string {
  const configured = process.env['CHATROOM_NODE_BIN'];
  if (configured !== undefined && configured.length > 0) return configured;
  const result = spawnSync('node', ['-p', 'process.execPath'], { encoding: 'utf8' });
  const resolved = result.stdout?.trim();
  return result.status === 0 && resolved !== undefined && resolved.length > 0 ? resolved : 'node';
}
const nodeBinary = resolveNodeBinary();

let home = '';
let fleetConvexUrl = '';
let cliEnv: NodeJS.ProcessEnv = process.env;
const fleetStatePath = () => statePath(home, fleetConvexUrl);
const fleetPidPath = () => pidPath(home, fleetConvexUrl);
const credentialsDir = () => fleetCredentialsDir(home, fleetConvexUrl);

const NETWORK_PORT = /(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):\d+/;
const LEGACY_LABEL = 'dev.chatroom.managed=true';
const FLEET_LABEL = 'dev.chatroom.fleet.managed=true';

const allOutput: string[] = [];
const secrets: string[] = [];

interface Result {
  status: number | null;
  stdout: string;
  stderr: string;
}

function readVersion(): string {
  const manifest = JSON.parse(readFileSync(join(cliRoot, 'package.json'), 'utf8')) as {
    version?: string;
  };
  if (!manifest.version) throw new Error('package.json has no version');
  return manifest.version;
}

const version = readVersion();
const image = fleetImageRef(version);

function record(result: Result): Result {
  allOutput.push(result.stdout, result.stderr);
  return result;
}

function run(args: string[], env: NodeJS.ProcessEnv = cliEnv): Result {
  const result = spawnSync(nodeBinary, [entry, ...args], { encoding: 'utf8', env });
  return record({
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  });
}

function runAsync(args: string[]): Promise<Result> {
  return new Promise((resolve) => {
    const child = spawn(nodeBinary, [entry, ...args], { env: cliEnv });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('close', (status) => resolve(record({ status, stdout, stderr })));
  });
}

function docker(args: string[]): Result {
  const result = spawnSync('docker', args, { encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
}

function must(result: Result, label: string): Result {
  assert(
    result.status === 0,
    `${label} exited ${String(result.status)}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`
  );
  return result;
}

function parseJson(text: string, label: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${label} did not print valid JSON:\n${text}`);
  }
}

function ensureImageAndBuild(): void {
  if (!existsSync(entry)) {
    console.log('Building the CLI bundle...');
    const built = spawnSync('bun', ['run', 'build'], { cwd: cliRoot, stdio: 'inherit' });
    assert(built.status === 0, 'CLI build failed');
  }
  const inspected = docker(['image', 'inspect', image]);
  if (inspected.status !== 0) {
    console.log(`Building ${image}...`);
    const built = spawnSync('bun', ['run', 'scripts/build-ephemeral-image.ts'], {
      cwd: cliRoot,
      stdio: 'inherit',
    });
    assert(built.status === 0, 'image build failed');
  }
}

function legacyCount(): number {
  const ids = docker(['ps', '-a', '--filter', `label=${LEGACY_LABEL}`, '-q']).stdout.trim();
  return ids.length === 0 ? 0 : ids.split('\n').length;
}

function fleetContainerIds(): string[] {
  // Scope the query to this proof's temporary fleet. An unscoped query would
  // list, and the cleanup would delete, another backend's containers.
  let fleetId: string;
  try {
    fleetId = readState().fleetId;
  } catch {
    return [];
  }
  const ids = docker([
    'ps',
    '-a',
    '--filter',
    `label=${FLEET_LABEL}`,
    '--filter',
    `label=dev.chatroom.fleet.id=${fleetId}`,
    '-q',
  ]).stdout.trim();
  return ids.length === 0 ? [] : ids.split('\n');
}

function readState(): {
  fleetId: string;
  machines: Record<string, { id: string; credentialId: string }>;
} {
  const raw = readFileSync(fleetStatePath(), 'utf8');
  return JSON.parse(raw) as {
    fleetId: string;
    machines: Record<string, { id: string; credentialId: string }>;
  };
}

function credentialFiles(): { id: string; path: string; value: string }[] {
  const state = readState();
  const result: { id: string; path: string; value: string }[] = [];
  for (const record of Object.values(state.machines)) {
    const path = join(credentialsDir(), `${record.credentialId}.token`);
    assert(existsSync(path), `credential file is missing for ${record.id}`);
    assert(statSync(path).isFile(), `credential path is not a regular file for ${record.id}`);
    assert(
      (statSync(path).mode & 0o777) === 0o600,
      `credential file mode is not 0600 for ${record.id}`
    );
    result.push({ id: record.id, path, value: readFileSync(path, 'utf8').trim() });
  }
  return result;
}

function captureCredentials(): void {
  for (const credential of credentialFiles()) {
    if (!secrets.includes(credential.value)) secrets.push(credential.value);
  }
}

function createOne(): string {
  const result = must(run(['ephemeral', 'machine', 'create', '--format=json']), 'create');
  const parsed = parseJson(result.stdout, 'create') as { machineId?: string; state?: string };
  assert(
    typeof parsed.machineId === 'string' && parsed.machineId.length > 0,
    'create printed a machineId'
  );
  assert(parsed.state === 'running', 'create printed state running');
  return parsed.machineId;
}

function listJson(): { machineId: string; state: string }[] {
  const result = must(run(['ephemeral', 'machine', 'list', '--format=json']), 'list');
  const parsed = parseJson(result.stdout, 'list');
  assert(Array.isArray(parsed), 'list printed a JSON array');
  return parsed as { machineId: string; state: string }[];
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForExit(pid: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!pidAlive(pid)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`PID ${pid} did not exit`);
}

function checkOutputs(): void {
  const output = allOutput.join('\n');
  for (const secret of secrets) {
    assert(secret.length > 0, 'a credential value is empty');
    assert(!output.includes(secret), 'a command output contains a credential value');
  }
  // `daemon status` names the configured backend. That URL can carry a port
  // for a local deployment, but it is not a fleet listener. Mask the known
  // backend URL before the network-port rule.
  const withoutBackend = output.split(fleetConvexUrl).join('<backend>');
  assert(!NETWORK_PORT.test(withoutBackend), 'a command output contains a network port');
}

/** Resolve the local development deployment from the repo config or `CONVEX_URL`. */
// fallow-ignore-next-line complexity
function resolveLocalConvexUrl(): string {
  const configured = process.env['CHATROOM_CONVEX_URL'] ?? process.env['CONVEX_URL'];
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

/** Create one CLI session through the browser approval flow. */
async function createCliSession(convexUrl: string): Promise<string> {
  const client = new ConvexHttpClient(convexUrl);
  const webSessionId = `proof-web-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  await client.mutation(api.auth.loginAnon, { sessionId: webSessionId as never });
  const request = await client.mutation(api.cliAuth.createAuthRequest, {
    deviceName: 'proof-ephemeral',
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
}

/** Write the temporary auth file for the proof session. */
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

function cleanup(): void {
  spawnSync(nodeBinary, [entry, 'ephemeral', 'daemon', 'stop'], {
    encoding: 'utf8',
    env: cliEnv,
  });
  const ids = fleetContainerIds();
  if (ids.length > 0) docker(['rm', '-f', ...ids]);
}

// fallow-ignore-next-line complexity
async function main(): Promise<void> {
  const legacyBefore = legacyCount();
  ensureImageAndBuild();

  const convexUrl = resolveLocalConvexUrl();
  fleetConvexUrl = convexUrl;
  const sessionId = await createCliSession(convexUrl);
  home = await mkdtemp(join(tmpdir(), 'chatroom-pe-'));
  cliEnv = { ...process.env, HOME: home, CHATROOM_CONVEX_URL: convexUrl };
  await writeAuthFile(convexUrl, sessionId);
  console.log(`Local Convex: ${convexUrl}`);
  console.log(`Temporary HOME: ${home}`);

  // The rename leaves no container command and no --container-id option.
  const containerGroup = run(['ephemeral', 'container', 'list']);
  assert(containerGroup.status !== 0, 'ephemeral container is not a registered command');
  assert(
    `${containerGroup.stdout}${containerGroup.stderr}`.includes('unknown command'),
    'the container group reports an unknown command'
  );
  const containerOption = run(['ephemeral', 'machine', 'list', '--container-id', 'x']);
  assert(containerOption.status !== 0, '--container-id is rejected');
  assert(
    `${containerOption.stdout}${containerOption.stderr}`.includes('unknown option'),
    '--container-id reports an unknown option'
  );
  console.log('✅ the container command group and --container-id are absent');

  // A stopped daemon is the only sane starting point.
  run(['ephemeral', 'daemon', 'stop']);
  const started = must(run(['ephemeral', 'daemon', 'start']), 'daemon start');
  assert(started.stdout.includes('Fleet daemon started'), 'start reports the new daemon');
  const secondStart = must(run(['ephemeral', 'daemon', 'start']), 'second daemon start');
  assert(secondStart.stdout.includes('already running'), 'a second start spawns nothing');
  const status = must(run(['ephemeral', 'daemon', 'status']), 'daemon status');
  assert(status.stdout.includes('is running'), 'status reports running');
  assert(status.stdout.includes('fleet.sock'), 'status prints the channel path');
  assert(status.stdout.includes('PID:'), 'status prints the PID');
  assert(status.stdout.includes('Machines: 0'), 'status prints the machine count');
  console.log('✅ daemon start, second start and status');

  const parallel = await Promise.all([
    runAsync(['ephemeral', 'machine', 'create', '--format=json']),
    runAsync(['ephemeral', 'machine', 'create', '--format=json']),
  ]);
  const ids = parallel.map((result, index) => {
    must(result, `parallel create ${index + 1}`);
    const parsed = parseJson(result.stdout, `parallel create ${index + 1}`) as {
      machineId?: string;
    };
    assert(
      typeof parsed.machineId === 'string' && parsed.machineId.length > 0,
      'parallel create printed a machineId'
    );
    return parsed.machineId;
  });
  assert(ids[0] !== ids[1], 'two parallel creates produced two different machine ids');
  console.log(`✅ two parallel creates: ${ids.join(', ')}`);

  const listed = listJson();
  for (const id of ids) {
    const matches = listed.filter((view) => view.machineId === id);
    assert(matches.length === 1, `list contains ${id} exactly once`);
    assert(matches[0]?.state === 'running', `${id} is running in list`);
  }
  console.log('✅ JSON list contains both ids exactly once');

  captureCredentials();
  const credentials = credentialFiles();
  assert(credentials.length === 2, 'two credential files exist while both machines run');
  console.log('✅ two credential files are regular files with mode 0600');

  const versions: string[] = [];
  for (const id of ids) {
    const ping = must(run(['ephemeral', 'machine', 'ping', '--machine-id', id]), `ping ${id}`);
    const match = /Version: (.+)/.exec(ping.stdout);
    assert(match !== null, `ping ${id} printed a version`);
    assert(/Round trip: \d+ ms/.test(ping.stdout), `ping ${id} printed a round trip`);
    versions.push(match[1] ?? '');
  }
  console.log(`✅ ping returned a version on both: ${versions.join(', ')}`);

  for (const id of ids)
    must(run(['ephemeral', 'machine', 'delete', '--machine-id', id]), `delete ${id}`);
  assert(listJson().length === 0, 'list is empty after deleting both machines');
  assert(fleetContainerIds().length === 0, 'no fleet Docker container remains after delete');
  console.log('✅ delete leaves an empty fleet');

  // Stop then start: leftovers report as stopped and still delete.
  const stoppedId = createOne();
  captureCredentials();
  must(run(['ephemeral', 'daemon', 'stop']), 'daemon stop');
  const stoppedList = listJson();
  const stoppedView = stoppedList.find((view) => view.machineId === stoppedId);
  assert(stoppedView?.state === 'stopped', 'a stopped fleet reports its machine as stopped');
  must(run(['ephemeral', 'daemon', 'start']), 'daemon start after stop');
  const restartedView = listJson().find((view) => view.machineId === stoppedId);
  assert(restartedView?.state === 'stopped', 'a restarted daemon keeps the machine stopped');
  must(run(['ephemeral', 'machine', 'delete', '--machine-id', stoppedId]), 'delete stopped');
  console.log('✅ daemon stop/start shows a stopped machine that still deletes');

  // Hard kill then start: leftovers report as orphaned and still delete.
  const orphanId = createOne();
  captureCredentials();
  const daemonPid = Number.parseInt(readFileSync(fleetPidPath(), 'utf8').trim(), 10);
  assert(Number.isFinite(daemonPid) && daemonPid > 0, 'the daemon PID file is valid');
  process.kill(daemonPid, 'SIGKILL');
  await waitForExit(daemonPid, 5000);
  must(run(['ephemeral', 'daemon', 'start']), 'daemon start after a hard kill');
  const orphanView = listJson().find((view) => view.machineId === orphanId);
  assert(orphanView?.state === 'orphaned', 'a hard kill leaves the machine orphaned');
  must(run(['ephemeral', 'machine', 'delete', '--machine-id', orphanId]), 'delete orphan');
  assert(listJson().length === 0, 'list is empty after deleting the orphan');
  assert(
    fleetContainerIds().length === 0,
    'no fleet Docker container remains after deleting the orphan'
  );
  console.log('✅ hard kill/start shows an orphaned machine that still deletes');

  must(run(['ephemeral', 'daemon', 'stop']), 'final daemon stop');

  const absentStatus = run(['ephemeral', 'daemon', 'status']);
  assert(absentStatus.status === 0, 'status without --require-running exits 0 when absent');
  assert(absentStatus.stdout.includes('not running'), 'status reports not running');
  const requiredStatus = run(['ephemeral', 'daemon', 'status', '--require-running']);
  assert(requiredStatus.status === 1, 'status --require-running exits 1 when absent');
  const createWithoutDaemon = run(['ephemeral', 'machine', 'create']);
  assert(createWithoutDaemon.status === 1, 'create exits 1 when the daemon is absent');
  assert(
    `${createWithoutDaemon.stdout}${createWithoutDaemon.stderr}`.includes('daemon is not running'),
    'create without a daemon names the cause'
  );
  assert(fleetContainerIds().length === 0, 'create without a daemon creates nothing');
  console.log('✅ status exit codes and create without a daemon');

  checkOutputs();
  console.log('✅ no command output contains a credential value');
  console.log('✅ no command output contains a network port');

  assert(legacyCount() === legacyBefore, 'the legacy breakout container count is unchanged');
  console.log(`✅ the ${legacyBefore} legacy breakout containers are unchanged`);

  assert(fleetContainerIds().length === 0, 'the fleet is empty at the end');
  await rm(home, { recursive: true, force: true });
  console.log('\nPASS: ephemeral machine fleet proof');
}

main().catch((error: unknown) => {
  console.error(`\n❌ ${error instanceof Error ? error.message : String(error)}`);
  cleanup();
  if (home.length > 0) void rm(home, { recursive: true, force: true });
  process.exit(1);
});
