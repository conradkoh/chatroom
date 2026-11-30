/**
 * The daemon's view of one breakout room at spawn time: is this working directory a room, which
 * container runs it, which session does the container use, which provider credentials it may use.
 *
 * `resolve` is the `BreakoutExecTargetResolver` seam every container harness consults: it returns
 * null for every host directory, so the host spawn path is byte-for-byte unchanged for main rooms.
 */

import { randomBytes, timingSafeEqual } from 'node:crypto';
import * as fs from 'node:fs/promises';

import { isProductionConvexUrl } from '@workspace/backend/prompts/utils/env.js';
import { breakoutContainerName } from '@workspace/backend/src/domain/entities/breakout-room.js';

import {
  breakoutHomeVolumeName,
  BREAKOUT_OPENCODE_CONTAINER_PORT,
  ensureBreakoutContainer,
  resolveBreakoutImageRef,
  resolvePublishedPort,
  toContainerConvexUrl,
} from './breakout-container-runtime.js';
import { BreakoutRuntimeError } from './breakout-errors.js';
import type { BreakoutExecTarget } from './breakout-exec-target.js';
import type { BreakoutGatewayRuntime } from './breakout-gateway-runtime.js';
import {
  getBreakoutRoomDir,
  getBreakoutRuntimePath,
  getBreakoutWorkspaceDir,
  isUnderBreakoutRoot,
} from './breakout-paths.js';
import type { DockerCli } from './docker-cli.js';
import { api, type Id } from '../../../../api.js';
import {
  readBreakoutCredentials,
  type BreakoutCredentials,
} from '../../../../infrastructure/breakout/breakout-credential-store.js';
import type { BackendOps } from '../../../../infrastructure/deps/index.js';
import { asConvexSessionId, type SessionId } from '../../../entry/daemon-types.js';

export interface BreakoutRuntimeSpec {
  chatroomId: string;
  parentChatroomId: string;
  lifecycle: string;
  generation: number;
  containerName: string;
  seed: { workingDir: string; workspaceId: string };
}

interface BreakoutRuntimeRecord {
  version: 1;
  sessionId: string;
  generation: number;
}

export interface BreakoutRuntimeRegistry {
  resolve(chatroomId: string, workingDir: string): Promise<BreakoutExecTarget | null>;
  isUnderBreakoutRoot(workingDir: string): boolean;
  /** The backend's runtime spec for a room, or null when the room is unknown to this machine. */
  getRoomSpec(chatroomId: string): Promise<BreakoutRuntimeSpec | null>;
  /** Reuses the recorded room session, or mints and records a fresh one for this generation. */
  ensureSession(chatroomId: string): Promise<{ sessionId: string; generation: number }>;
  clearSession(chatroomId: string): Promise<void>;
  /** True when the presented session is the one this daemon minted for the room. */
  matchesRecordedSession(chatroomId: string, sessionId: string): Promise<boolean>;
}

export interface BreakoutRuntimeRegistryDeps {
  machineId: string;
  sessionId: SessionId;
  convexUrl: string;
  backend: Pick<BackendOps, 'query' | 'mutation'>;
  docker: DockerCli;
  cliVersion: string;
  /** The daemon's breakout gateway; `resolve` starts it so the room gets a URL to dial. */
  gateway: Pick<BreakoutGatewayRuntime, 'ensureStarted'>;
  env?: NodeJS.ProcessEnv | undefined;
  homeDir?: string | undefined;
  hostUid?: number | undefined;
  hostGid?: number | undefined;
  readCredentials?: ((convexUrl: string) => Promise<BreakoutCredentials>) | undefined;
}

const RUNTIME_FILE_MODE = 0o600;

/** A runtime.json record this daemon wrote: version 1 with a session and a generation. */
function isRuntimeRecord(value: Partial<BreakoutRuntimeRecord>): value is BreakoutRuntimeRecord {
  return (
    value.version === 1 &&
    typeof value.sessionId === 'string' &&
    typeof value.generation === 'number'
  );
}

/** The container URL for a non-production host URL; production is never forwarded. */
function containerConvexUrlFor(convexUrl: string): string | null {
  return isProductionConvexUrl(convexUrl) ? null : toContainerConvexUrl(convexUrl).url;
}

async function isDirectory(path: string): Promise<boolean> {
  return fs.stat(path).then(
    (stat) => stat.isDirectory(),
    () => false
  );
}

/** The uid/gid the container runs as: the host user, or the injected identity in tests. */
// fallow-ignore-next-line complexity
function hostIdentity(deps: BreakoutRuntimeRegistryDeps): { hostUid: number; hostGid: number } {
  return {
    hostUid: deps.hostUid ?? process.getuid?.() ?? 1000,
    hostGid: deps.hostGid ?? process.getgid?.() ?? 1000,
  };
}

/**
 * The room's published OpenCode port, looked up once per target. A container created before the
 * port was published has none, and refuses with a re-provision message instead of being recreated.
 */
function memoisedOpencodeHostPort(docker: DockerCli, containerName: string): () => Promise<number> {
  let port: number | undefined;
  return async () => {
    if (port !== undefined) return port;
    const published = await resolvePublishedPort(
      docker,
      containerName,
      BREAKOUT_OPENCODE_CONTAINER_PORT
    );
    if (published === null) {
      throw new BreakoutRuntimeError(
        'BREAKOUT_CONTAINER_START_FAILED',
        `Room container ${containerName} publishes no OpenCode port (it was created before OpenCode support). Retire the room and create it again.`
      );
    }
    port = published;
    return published;
  };
}

/** `ensureRunning` for one room: refuse a missing workspace, then ensure the container. */
// fallow-ignore-next-line complexity
async function ensureRoomContainer(
  deps: BreakoutRuntimeRegistryDeps,
  spec: BreakoutRuntimeSpec,
  workspaceDir: string
): Promise<void> {
  // A missing workspace would let Docker create the bind-mount source as root: refuse instead.
  if (!(await isDirectory(workspaceDir))) {
    throw new BreakoutRuntimeError(
      'BREAKOUT_CONTAINER_START_FAILED',
      `Breakout room ${spec.chatroomId} has no workspace on this machine; re-provision the room.`
    );
  }
  const result = await ensureBreakoutContainer(
    deps.docker,
    {
      chatroomId: spec.chatroomId,
      containerName: spec.containerName || breakoutContainerName(spec.chatroomId),
      imageRef: resolveBreakoutImageRef(deps.env ?? process.env, deps.cliVersion),
      hostWorkspaceDir: workspaceDir,
      homeVolume: breakoutHomeVolumeName(spec.chatroomId),
      machineId: deps.machineId,
      convexUrl: deps.convexUrl,
      ...hostIdentity(deps),
    },
    () => undefined
  );
  if (!result.ok) throw new BreakoutRuntimeError(result.code, result.message);
}

export function createBreakoutRuntimeRegistry(
  deps: BreakoutRuntimeRegistryDeps
): BreakoutRuntimeRegistry {
  const home = deps.homeDir;
  const readCredentials = deps.readCredentials ?? readBreakoutCredentials;
  const convexSessionId = asConvexSessionId(deps.sessionId);

  const getRoomSpec = async (chatroomId: string): Promise<BreakoutRuntimeSpec | null> =>
    (await deps.backend.query(api.breakoutRooms.getBreakoutRuntimeSpec, {
      sessionId: convexSessionId,
      machineId: deps.machineId,
      chatroomId: chatroomId as Id<'chatroom_rooms'>,
    })) as BreakoutRuntimeSpec | null;

  /** The room's spec, or a retired refusal. Shared by every path that acts for a room. */
  const requireLiveSpec = async (chatroomId: string): Promise<BreakoutRuntimeSpec> => {
    const spec = await getRoomSpec(chatroomId);
    if (!spec || spec.lifecycle === 'retired') {
      throw new BreakoutRuntimeError(
        'BREAKOUT_ROOM_RETIRED',
        `Breakout room ${chatroomId} is retired.`
      );
    }
    return spec;
  };

  const readRecord = async (chatroomId: string): Promise<BreakoutRuntimeRecord | null> => {
    try {
      const parsed = JSON.parse(
        await fs.readFile(getBreakoutRuntimePath(chatroomId, home), 'utf8')
      ) as Partial<BreakoutRuntimeRecord>;
      return isRuntimeRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  };

  const writeRecord = async (chatroomId: string, record: BreakoutRuntimeRecord): Promise<void> => {
    await fs.mkdir(getBreakoutRoomDir(chatroomId, home), { recursive: true, mode: 0o700 });
    const path = getBreakoutRuntimePath(chatroomId, home);
    const tempPath = `${path}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
    await fs.writeFile(tempPath, JSON.stringify(record, null, 2), { mode: RUNTIME_FILE_MODE });
    await fs.rename(tempPath, path);
  };

  const clearSession = async (chatroomId: string): Promise<void> => {
    await fs.rm(getBreakoutRuntimePath(chatroomId, home), { force: true });
  };

  /**
   * True when the presented session is the record this daemon wrote for the room. A missing or
   * unreadable record is false: the gateway never authenticates against anything but disk truth.
   */
  const matchesRecordedSession = async (
    chatroomId: string,
    sessionId: string
  ): Promise<boolean> => {
    const record = await readRecord(chatroomId);
    if (!record) return false;
    const presented = Buffer.from(sessionId);
    const recorded = Buffer.from(record.sessionId);
    return presented.length === recorded.length && timingSafeEqual(presented, recorded);
  };

  const ensureSession = async (chatroomId: string) => {
    const spec = await requireLiveSpec(chatroomId);
    const existing = await readRecord(chatroomId);
    if (existing && existing.generation === spec.generation) {
      return { sessionId: existing.sessionId, generation: spec.generation };
    }
    // Minting revokes the previous session server-side: one live credential per room.
    const created = (await deps.backend.mutation(api.breakoutRooms.createBreakoutRuntimeSession, {
      sessionId: convexSessionId,
      machineId: deps.machineId,
      chatroomId: chatroomId as Id<'chatroom_rooms'>,
      generation: spec.generation,
    })) as { sessionId: string };
    await writeRecord(chatroomId, {
      version: 1,
      sessionId: created.sessionId,
      generation: spec.generation,
    });
    return { sessionId: created.sessionId, generation: spec.generation };
  };

  const resolve = async (
    chatroomId: string,
    workingDir: string
  ): Promise<BreakoutExecTarget | null> => {
    if (!isUnderBreakoutRoot(workingDir, home)) return null;

    const spec = await requireLiveSpec(chatroomId);
    // Every provider's credential: the harness picks the one it needs at exec time.
    const credentials = await readCredentials(deps.convexUrl);
    const session = await ensureSession(chatroomId);
    const workspaceDir = getBreakoutWorkspaceDir(spec.chatroomId, home);
    // Starts the gateway before the turn can run, so the room's `chatroom breakout handoff` has a URL.
    const gateway = await deps.gateway.ensureStarted();
    const containerName = spec.containerName || breakoutContainerName(spec.chatroomId);

    return {
      chatroomId: spec.chatroomId,
      containerName,
      hostWorkspaceDir: workspaceDir,
      ensureRunning: () => ensureRoomContainer(deps, spec, workspaceDir),
      credentials,
      breakoutSessionId: session.sessionId,
      containerConvexUrl: containerConvexUrlFor(deps.convexUrl),
      gatewayUrl: gateway.containerUrl,
      opencodeHostPort: memoisedOpencodeHostPort(deps.docker, containerName),
    };
  };

  return {
    resolve,
    isUnderBreakoutRoot: (workingDir: string) => isUnderBreakoutRoot(workingDir, home),
    getRoomSpec,
    ensureSession,
    clearSession,
    matchesRecordedSession,
  };
}
