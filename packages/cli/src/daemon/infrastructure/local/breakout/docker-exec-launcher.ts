/**
 * `docker exec` into a room container for one turn, for any harness.
 *
 * The caller's `cwd` is a host path under the room workspace; it is mapped to `/workspace/<rel>`.
 * Only env *names* go into argv (`-e NAME`); values travel in the docker client's environment.
 */

import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';

import type { SpawnedProcess, SpawnOptions } from '@anthropic-ai/claude-agent-sdk';
import type { BreakoutSupportedHarness } from '@workspace/backend/src/domain/entities/breakout-room.js';

import { buildBreakoutExecEnv } from './breakout-exec-env.js';
import { mapHostCwdToContainer, type BreakoutExecTarget } from './breakout-exec-target.js';
import { DOCKER_TIMEOUT_MS, type DockerCli } from './docker-cli.js';

/** The in-image wrapper that records the child pid before `exec`ing the command. */
export const CONTAINER_EXEC_WRAPPER = '/usr/local/bin/chatroom-exec';
/** The in-image helper that signals a recorded exec child. */
export const CONTAINER_EXEC_KILL = '/usr/local/bin/chatroom-exec-kill';

export interface DockerExecSpawnSpec {
  harness: BreakoutSupportedHarness;
  /** The caller's SDK env; only claude-sdk's allowlisted prefixes cross into the container. */
  sdkEnv?: Record<string, string | undefined> | undefined;
  /** Host cwd to map under /workspace; defaults to the room workspace root. */
  cwdHostPath?: string | undefined;
  /** Container command after `--`, e.g. ['/usr/local/bin/claude', ...args]. */
  argv: readonly string[];
  signal?: AbortSignal | undefined;
}

/** Docker client env keys worth keeping; everything else (provider secrets) is dropped. */
const DOCKER_CLIENT_ENV_KEYS = [
  'PATH',
  'HOME',
  'DOCKER_HOST',
  'DOCKER_CONTEXT',
  'DOCKER_CONFIG',
  'DOCKER_CERT_PATH',
  'DOCKER_TLS_VERIFY',
] as const;

function dockerClientEnv(valuesFromRoom: Record<string, string>): NodeJS.ProcessEnv {
  const clientEnv: NodeJS.ProcessEnv = {};
  for (const key of DOCKER_CLIENT_ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) clientEnv[key] = value;
  }
  return Object.assign(clientEnv, valuesFromRoom);
}

/**
 * Spawns `spec.argv` inside the room container as one `docker exec -i` client.
 *
 * The harness-neutral seam: Claude reaches it through `createDockerExecClaudeSpawner`, and the
 * opencode-sdk transport calls it directly for `opencode serve` (Pi reuses it in P5).
 */
export function createDockerExecSpawner(
  docker: DockerCli,
  target: BreakoutExecTarget,
  spec: DockerExecSpawnSpec
): ChildProcessWithoutNullStreams {
  // A call without a cwd runs at the workspace root.
  const cwd = mapHostCwdToContainer(
    target.hostWorkspaceDir,
    spec.cwdHostPath ?? target.hostWorkspaceDir
  );
  const execId = randomUUID();
  const env = buildBreakoutExecEnv({
    sdkEnv: spec.sdkEnv ?? {},
    harness: spec.harness,
    credentials: target.credentials,
    breakoutSessionId: target.breakoutSessionId,
    chatroomId: target.chatroomId,
    gatewayUrl: target.gatewayUrl,
    containerConvexUrl: target.containerConvexUrl,
  });

  const argv = [
    'exec',
    '-i',
    '-w',
    cwd,
    ...env.names.flatMap((name) => ['-e', name]),
    target.containerName,
    CONTAINER_EXEC_WRAPPER,
    execId,
    '--',
    ...spec.argv,
  ];

  const child = docker.spawnInteractive(argv, {
    env: dockerClientEnv(env.values),
    signal: spec.signal,
  });

  // Killing the local `docker exec` client alone leaves the remote child running, so the
  // container-side process is signalled too. Fire-and-forget: `kill()` is synchronous by contract.
  const localKill = child.kill.bind(child);
  Object.assign(child, {
    kill: (signal: NodeJS.Signals) => {
      void docker
        .run(['exec', target.containerName, CONTAINER_EXEC_KILL, execId, signal], {
          timeoutMs: DOCKER_TIMEOUT_MS.oneShot,
        })
        .catch(() => undefined);
      return localKill(signal);
    },
  });

  return child;
}

/** `spawnClaudeCodeProcess` for a breakout room. Semantics identical to the pre-P3 spawner. */
export function createDockerExecClaudeSpawner(
  docker: DockerCli,
  target: BreakoutExecTarget
): (options: SpawnOptions) => SpawnedProcess {
  return (options) =>
    createDockerExecSpawner(docker, target, {
      harness: 'claude-sdk',
      sdkEnv: options.env,
      cwdHostPath: options.cwd,
      signal: options.signal,
      argv: ['/usr/local/bin/claude', ...options.args],
    }) as unknown as SpawnedProcess;
}
