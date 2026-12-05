/**
 * The room container: create it once, start it on demand — never remove it.
 *
 * Labels are the identity: `dev.chatroom.managed=true`, `dev.chatroom.breakout-chatroom-id=<id>`,
 * `dev.chatroom.machine-id=<machine>`. Reconcile and the running cap read them back with
 * `docker ps --filter label=...`, so no local state file is needed.
 */

import type { BreakoutLifecycleFailureCode } from './breakout-errors.js';
import { DOCKER_TIMEOUT_MS, type DockerCli } from './docker-cli.js';

const MANAGED_LABEL = 'dev.chatroom.managed';
const CHATROOM_ID_LABEL = 'dev.chatroom.breakout-chatroom-id';
const MACHINE_ID_LABEL = 'dev.chatroom.machine-id';
const CONTAINER_NAME_PREFIX = 'chatroom-breakout-';
/** Idle command that keeps the room container alive between turns. */
const KEEPALIVE_COMMAND = ['sleep', 'infinity'] as const;
/** The OpenCode server's fixed port inside the room container. */
export const BREAKOUT_OPENCODE_CONTAINER_PORT = 4096;
/**
 * The container's OpenCode server binds every interface: the published `127.0.0.1::4096` mapping
 * forwards to the container interface, so a loopback-only bind would be unreachable from the host.
 */
export const BREAKOUT_OPENCODE_CONTAINER_BIND_HOST = '0.0.0.0';

export type BreakoutProvisioningStep = 'seeding' | 'pulling_image' | 'starting_container';

export interface BreakoutContainerSpec {
  chatroomId: string;
  containerName: string;
  imageRef: string;
  /** Host directory bind-mounted at /workspace. */
  hostWorkspaceDir: string;
  /** Named volume mounted at /home/node (holds the harness config and transcripts). */
  homeVolume: string;
  machineId: string;
  /** The daemon's resolved Convex URL (host form). */
  convexUrl: string;
  hostUid: number;
  hostGid: number;
}

export type EnsureBreakoutContainerResult =
  { ok: true } | { ok: false; code: BreakoutLifecycleFailureCode; message: string };

export function breakoutHomeVolumeName(chatroomId: string): string {
  return `chatroom-breakout-${chatroomId}-home`;
}

/**
 * `CHATROOM_BREAKOUT_IMAGE` overrides the published image (local development / air-gapped hosts).
 * Without it, rooms pull `ghcr.io/conradkoh/chatroom-breakout:<cliVersion>`, published by
 * `.github/workflows/publish-breakout-image.yml` on every merge to master.
 * `pnpm --filter chatroom-cli breakout-image:build` builds the same image locally as
 * `chatroom-breakout:dev`.
 */
export function resolveBreakoutImageRef(env: NodeJS.ProcessEnv, cliVersion: string): string {
  const override = env.CHATROOM_BREAKOUT_IMAGE?.trim();
  return override && override.length > 0
    ? override
    : `ghcr.io/conradkoh/chatroom-breakout:${cliVersion}`;
}

/**
 * A container cannot reach the host through 127.0.0.1. Rewrite loopback URLs to
 * host.docker.internal. The host-gateway mapping itself (`--add-host`) is added unconditionally by
 * `createArgs`, so this helper only rewrites the URL.
 */
export function toContainerConvexUrl(url: string): { url: string } {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { url };
  }
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') return { url };
  parsed.hostname = 'host.docker.internal';
  return { url: parsed.toString().replace(/\/$/, '') };
}

const IMAGE_HINT =
  'Set CHATROOM_BREAKOUT_IMAGE to a pullable image, or build the local image with `pnpm --filter chatroom-cli breakout-image:build` (tag `chatroom-breakout:dev`).';

function failureText(result: { stderr: string; stdout: string }, fallback: string): string {
  return (result.stderr || result.stdout).trim() || fallback;
}

/** The uid the container runs as. A root host user cannot own files usefully, so it maps to 1000. */
function containerUser(spec: Pick<BreakoutContainerSpec, 'hostUid' | 'hostGid'>): string {
  return spec.hostUid === 0 ? '1000:1000' : `${spec.hostUid}:${spec.hostGid}`;
}

/**
 * `docker port` prints `host:port` per address family (`0.0.0.0:54321`, `[::]:54321`). Every line
 * ends in the port, so the first line whose trailing field is a valid port wins.
 */
function parsePublishedPort(stdout: string): number | null {
  const ports = stdout
    .split('\n')
    .map((line) => Number(line.trim().split(':').pop()))
    .filter((port) => Number.isInteger(port) && port > 0 && port <= 65_535);
  return ports[0] ?? null;
}

/** The loopback host port Docker published for `containerPort`, or null when it published none. */
export async function resolvePublishedPort(
  docker: DockerCli,
  containerName: string,
  containerPort: number
): Promise<number | null> {
  const result = await docker.run(['port', containerName, `${containerPort}/tcp`], {
    timeoutMs: DOCKER_TIMEOUT_MS.inspect,
  });
  return result.exitCode === 0 ? parsePublishedPort(result.stdout) : null;
}

/** Pulls the image when it is not present locally. */
async function ensureImage(
  docker: DockerCli,
  imageRef: string,
  onStep: (step: BreakoutProvisioningStep) => void
): Promise<EnsureBreakoutContainerResult | null> {
  const image = await docker.run(['image', 'inspect', '--format', '{{.Id}}', imageRef], {
    timeoutMs: DOCKER_TIMEOUT_MS.inspect,
  });
  if (image.exitCode === 0) return null;
  onStep('pulling_image');
  const pull = await docker.run(['pull', imageRef], { timeoutMs: DOCKER_TIMEOUT_MS.pull });
  if (pull.exitCode === 0) return null;
  if (pull.timedOut) {
    const minutes = Math.round(DOCKER_TIMEOUT_MS.pull / 60_000);
    return {
      ok: false,
      code: 'BREAKOUT_IMAGE_UNAVAILABLE',
      message: `Pulling ${imageRef} timed out after ${minutes} minutes and was stopped. Run \`docker pull ${imageRef}\` once in a terminal, then restart the room.`,
    };
  }
  return {
    ok: false,
    code: 'BREAKOUT_IMAGE_UNAVAILABLE',
    message: `Cannot pull ${imageRef}: ${failureText(pull, 'docker pull failed')}. ${IMAGE_HINT}`,
  };
}

/** Creates the home volume when missing. Returns whether it was created now. */
async function ensureVolume(
  docker: DockerCli,
  homeVolume: string
): Promise<{ ok: true; created: boolean } | { ok: false; message: string }> {
  const volume = await docker.run(['volume', 'inspect', homeVolume], {
    timeoutMs: DOCKER_TIMEOUT_MS.volume,
  });
  if (volume.exitCode === 0) return { ok: true, created: false };
  const created = await docker.run(['volume', 'create', homeVolume], {
    timeoutMs: DOCKER_TIMEOUT_MS.volume,
  });
  if (created.exitCode !== 0) {
    return {
      ok: false,
      message: `Cannot create volume ${homeVolume}: ${failureText(created, 'volume create failed')}`,
    };
  }
  return { ok: true, created: true };
}

/**
 * The image runs as `node` (uid 1000). A volume mounted over /home/node arrives root-owned, so
 * hand it to the uid the container runs as.
 */
async function chownHomeVolume(
  docker: DockerCli,
  spec: BreakoutContainerSpec
): Promise<{ ok: true } | { ok: false; message: string }> {
  const chown = await docker.run(
    [
      'run',
      '--rm',
      '--user',
      '0',
      '-v',
      `${spec.homeVolume}:/home/node`,
      spec.imageRef,
      'chown',
      containerUser(spec),
      '/home/node',
    ],
    { timeoutMs: DOCKER_TIMEOUT_MS.oneShot }
  );
  if (chown.exitCode === 0) return { ok: true };
  return {
    ok: false,
    message: `Cannot prepare ${spec.homeVolume}: ${failureText(chown, 'chown failed')}`,
  };
}

function createArgs(spec: BreakoutContainerSpec): string[] {
  return [
    'create',
    '--name',
    spec.containerName,
    '--init',
    '--restart',
    'no',
    '--label',
    `${MANAGED_LABEL}=true`,
    '--label',
    `${CHATROOM_ID_LABEL}=${spec.chatroomId}`,
    '--label',
    `${MACHINE_ID_LABEL}=${spec.machineId}`,
    '--user',
    containerUser(spec),
    '-v',
    `${spec.hostWorkspaceDir}:/workspace`,
    '-v',
    `${spec.homeVolume}:/home/node`,
    // Loopback + ephemeral host port: only the daemon on this host can reach the room's OpenCode
    // server. Containers created before P3 keep their HostConfig; `opencodeHostPort()` refuses with a
    // re-provision message instead of recreating them.
    '-p',
    `127.0.0.1::${BREAKOUT_OPENCODE_CONTAINER_PORT}`,
    '-w',
    '/workspace',
    // No secrets at create: the credential arrives per exec through `-e NAME`.
    '-e',
    'HOME=/home/node',
    '-e',
    'CLAUDE_CONFIG_DIR=/home/node/.claude',
    // Always: Linux needs the host-gateway mapping to resolve the daemon gateway; macOS
    // resolves host.docker.internal itself. Containers created before P8a on Linux must be
    // re-provisioned.
    '--add-host',
    'host.docker.internal:host-gateway',
    spec.imageRef,
    // The container must outlive its create: `exec` runs turns inside it, so it idles here.
    KEEPALIVE_COMMAND[0],
    ...KEEPALIVE_COMMAND.slice(1),
  ];
}

/** Creates the container once; a no-op when the managed container already exists. */
async function createContainer(
  docker: DockerCli,
  spec: BreakoutContainerSpec
): Promise<{ ok: true } | { ok: false; message: string }> {
  const created = await docker.run(createArgs(spec), { timeoutMs: DOCKER_TIMEOUT_MS.create });
  if (created.exitCode === 0) return { ok: true };
  return {
    ok: false,
    message: `Cannot create ${spec.containerName}: ${failureText(created, 'create failed')}`,
  };
}

/** The room's container already exists under another identity: refuse to adopt it. */
function nameConflict(
  existing: ContainerInspection,
  spec: BreakoutContainerSpec
): EnsureBreakoutContainerResult | null {
  if (!existing.exists || existing.matches) return null;
  return {
    ok: false,
    code: 'BREAKOUT_CONTAINER_NAME_CONFLICT',
    message: `Container ${spec.containerName} exists but is not a managed container for room ${spec.chatroomId}.`,
  };
}

/** Volume and container creation, in order. The volume is chowned whenever it or the container is new. */
// fallow-ignore-next-line complexity
async function prepareRoom(
  docker: DockerCli,
  spec: BreakoutContainerSpec,
  existing: ContainerInspection
): Promise<{ ok: true } | { ok: false; message: string }> {
  const volume = await ensureVolume(docker, spec.homeVolume);
  if (!volume.ok) return volume;
  if (volume.created || !existing.exists) {
    const chown = await chownHomeVolume(docker, spec);
    if (!chown.ok) return chown;
  }
  if (existing.exists) return { ok: true };
  return createContainer(docker, spec);
}

/**
 * ensure → pull the image if needed, prepare the home volume, create once, start if stopped.
 * Idempotent: a running managed container is left as it is.
 */
// fallow-ignore-next-line complexity
export async function ensureBreakoutContainer(
  docker: DockerCli,
  spec: BreakoutContainerSpec,
  onStep: (step: BreakoutProvisioningStep) => void
): Promise<EnsureBreakoutContainerResult> {
  const pulled = await ensureImage(docker, spec.imageRef, onStep);
  if (pulled) return pulled;

  const existing = await inspectContainer(docker, spec.containerName);
  const conflict = nameConflict(existing, spec);
  if (conflict) return conflict;

  const prepared = await prepareRoom(docker, spec, existing);
  if (!prepared.ok)
    return { ok: false, code: 'BREAKOUT_CONTAINER_START_FAILED', message: prepared.message };

  if (existing.running) return { ok: true };
  onStep('starting_container');
  const started = await docker.run(['start', spec.containerName], {
    timeoutMs: DOCKER_TIMEOUT_MS.start,
  });
  if (started.exitCode === 0) return { ok: true };
  return {
    ok: false,
    code: 'BREAKOUT_CONTAINER_START_FAILED',
    message: `Cannot start ${spec.containerName}: ${failureText(started, 'start failed')}`,
  };
}

interface ContainerInspection {
  exists: boolean;
  running: boolean;
  /** True when the labels identify this as the managed container for the expected room. */
  matches: boolean;
}

const ABSENT: ContainerInspection = { exists: false, running: false, matches: false };

/** Pure: the labels say managed, and the room id (from the name) agrees with the label. */
function labelsIdentifyRoom(labels: Record<string, string>, containerName: string): boolean {
  if (labels[MANAGED_LABEL] !== 'true') return false;
  if (!containerName.startsWith(CONTAINER_NAME_PREFIX)) return true;
  return labels[CHATROOM_ID_LABEL] === containerName.slice(CONTAINER_NAME_PREFIX.length);
}

interface InspectedContainer {
  State?: { Running?: boolean };
  Config?: { Labels?: Record<string, string> | null };
}

/** The first entry of `docker container inspect` output, or null when it is not parseable. */
function parseInspectedJson(stdout: string): InspectedContainer | null {
  try {
    const [inspected] = JSON.parse(stdout) as (InspectedContainer | undefined)[];
    return inspected ?? null;
  } catch {
    return null;
  }
}

// fallow-ignore-next-line complexity
function parseInspection(stdout: string, containerName: string): ContainerInspection {
  const inspected = parseInspectedJson(stdout);
  if (!inspected) return { exists: true, running: false, matches: false };
  return {
    exists: true,
    running: inspected.State?.Running === true,
    matches: labelsIdentifyRoom(inspected.Config?.Labels ?? {}, containerName),
  };
}

async function inspectContainer(
  docker: DockerCli,
  containerName: string
): Promise<ContainerInspection> {
  const result = await docker.run(['container', 'inspect', containerName], {
    timeoutMs: DOCKER_TIMEOUT_MS.inspect,
  });
  if (result.exitCode !== 0 || !result.stdout.trim()) return ABSENT;
  return parseInspection(result.stdout, containerName);
}

/** Kills every exec child of the container that is still running. Best effort: a stopped container has none. */
async function killBreakoutExecChildren(docker: DockerCli, containerName: string): Promise<void> {
  await docker.run(['exec', containerName, '/usr/local/bin/chatroom-exec-kill', '--all'], {
    timeoutMs: DOCKER_TIMEOUT_MS.oneShot,
  });
}

/**
 * Kill any exec child left behind, then stop. Never removes the container.
 * A stop that does not succeed throws, so the caller reports it instead of assuming the room is down.
 */
export async function stopBreakoutContainer(
  docker: DockerCli,
  containerName: string
): Promise<void> {
  await killBreakoutExecChildren(docker, containerName);
  const stopped = await docker.run(['stop', '-t', '10', containerName], {
    timeoutMs: DOCKER_TIMEOUT_MS.stop,
  });
  if (stopped.exitCode !== 0) {
    throw new Error(`Cannot stop ${containerName}: ${failureText(stopped, 'stop failed')}`);
  }
}

export interface ManagedBreakoutContainer {
  chatroomId: string;
  containerName: string;
  running: boolean;
}

/** Every container this daemon created, read back from labels. A failed listing is "none". */
export async function listManagedBreakoutContainers(
  docker: DockerCli
): Promise<ManagedBreakoutContainer[]> {
  const result = await docker.run(
    [
      'ps',
      '-a',
      '--filter',
      `label=${MANAGED_LABEL}=true`,
      '--format',
      `{{.Names}}\t{{.Label "${CHATROOM_ID_LABEL}"}}\t{{.State}}`,
    ],
    { timeoutMs: DOCKER_TIMEOUT_MS.ps }
  );
  if (result.exitCode !== 0) return [];
  return result.stdout
    .split('\n')
    .map((line) => line.trim().split('\t'))
    .flatMap(([containerName = '', chatroomId = '', state = '']) =>
      containerName && chatroomId
        ? [{ chatroomId, containerName, running: state === 'running' }]
        : []
    );
}

interface BreakoutRoomState {
  chatroomId: string;
  lifecycle: string;
  generation: number;
}

export interface ReconcileBreakoutContainersDeps {
  docker: DockerCli;
  listRoomStates(chatroomIds: string[]): Promise<BreakoutRoomState[]>;
  log?: ((message: string) => void) | undefined;
}

export interface ReconcileBreakoutContainersOptions {
  /**
   * Clear exec children of live, running containers. Only safe at daemon startup: during a refresh a
   * live room's Claude turn may be in flight, and killing its exec would abort that turn.
   */
  clearStrayExecs: boolean;
}

/** Lifecycles whose container must not outlive the room. A room the backend does not know is not live. */
const ENDED_LIFECYCLES: ReadonlySet<string> = new Set(['retired', 'stopped']);

function isLiveLifecycle(lifecycle: string | undefined): boolean {
  return lifecycle !== undefined && !ENDED_LIFECYCLES.has(lifecycle);
}

/**
 * Stops the container of every room the backend no longer considers live (retired, stopped, or
 * unknown to the backend), so a container never outlives its room. Never throws: a reconcile
 * failure must not break the capability refresh or daemon start.
 */
export async function reconcileBreakoutContainers(
  deps: ReconcileBreakoutContainersDeps,
  options: ReconcileBreakoutContainersOptions
): Promise<void> {
  const log = deps.log ?? ((message: string) => console.warn(message));
  try {
    await settleManagedContainers(deps, options, log);
  } catch (error) {
    log(`[breakout] reconcile failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function settleManagedContainers(
  deps: ReconcileBreakoutContainersDeps,
  options: ReconcileBreakoutContainersOptions,
  log: (message: string) => void
): Promise<void> {
  const containers = await listManagedBreakoutContainers(deps.docker);
  // Nothing of ours exists: return before any backend call (keeps refresh tests hermetic).
  if (containers.length === 0) return;

  const states = await deps.listRoomStates(containers.map((container) => container.chatroomId));
  const lifecycleByRoom = new Map(states.map((state) => [state.chatroomId, state.lifecycle]));
  for (const container of containers) {
    const live = isLiveLifecycle(lifecycleByRoom.get(container.chatroomId));
    await settleContainer(deps.docker, container, live, options, log);
  }
}

/** Stops a container whose room is not live; otherwise clears its strays when the caller asked. */
async function settleContainer(
  docker: DockerCli,
  container: ManagedBreakoutContainer,
  live: boolean,
  options: ReconcileBreakoutContainersOptions,
  log: (message: string) => void
): Promise<void> {
  if (!live) {
    log(
      `[breakout] stopping ${container.containerName} (room ${container.chatroomId} is not live)`
    );
    await stopBreakoutContainer(docker, container.containerName);
    return;
  }
  if (options.clearStrayExecs && container.running) {
    await killBreakoutExecChildren(docker, container.containerName);
  }
}
