/**
 * `spawnClaudeCodeProcess` for a breakout room: `docker exec` into the room container.
 *
 * The SDK's `cwd` is a host path under the room workspace; it is mapped to `/workspace/<rel>`.
 * Only env *names* go into argv (`-e NAME`); values travel in the docker client's environment.
 */

import { randomUUID } from 'node:crypto';
import { isAbsolute, relative, resolve, sep } from 'node:path';

import type { SpawnedProcess, SpawnOptions } from '@anthropic-ai/claude-agent-sdk';

import { buildBreakoutExecEnv } from './breakout-exec-env.js';
import { DOCKER_TIMEOUT_MS, type DockerCli } from './docker-cli.js';
import type { BreakoutCredential } from '../../../../infrastructure/breakout/breakout-credential-store.js';

export interface BreakoutExecTarget {
  chatroomId: string;
  containerName: string;
  /** Absolute host path bind-mounted at /workspace. */
  hostWorkspaceDir: string;
  /** Makes the container exist and run before every turn. */
  ensureRunning(): Promise<void>;
  credential: BreakoutCredential;
  breakoutSessionId: string;
  containerConvexUrl: string | null;
  /** Container-reachable daemon gateway (`http://host.docker.internal:<port>`). */
  gatewayUrl: string;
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

/** Maps a host cwd under the room workspace to its /workspace path. Anything outside is refused. */
function mapHostCwdToContainer(hostWorkspaceDir: string, cwd: string): string {
  const workspace = resolve(hostWorkspaceDir);
  const relativePath = relative(workspace, resolve(cwd));
  if (relativePath.startsWith('..') || isAbsolute(relativePath)) {
    throw new Error(
      `Breakout working directory ${cwd} is outside the room workspace ${hostWorkspaceDir}`
    );
  }
  return relativePath === '' ? '/workspace' : `/workspace/${relativePath.split(sep).join('/')}`;
}

function dockerClientEnv(valuesFromRoom: Record<string, string>): NodeJS.ProcessEnv {
  const clientEnv: NodeJS.ProcessEnv = {};
  for (const key of DOCKER_CLIENT_ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) clientEnv[key] = value;
  }
  return Object.assign(clientEnv, valuesFromRoom);
}

export function createDockerExecClaudeSpawner(
  docker: DockerCli,
  target: BreakoutExecTarget
): (options: SpawnOptions) => SpawnedProcess {
  return (options) => {
    // An SDK call without a cwd runs at the workspace root.
    const cwd = mapHostCwdToContainer(
      target.hostWorkspaceDir,
      options.cwd ?? target.hostWorkspaceDir
    );
    const execId = randomUUID();
    const env = buildBreakoutExecEnv({
      sdkEnv: options.env,
      credential: target.credential,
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
      '/usr/local/bin/chatroom-claude-exec',
      execId,
      '--',
      '/usr/local/bin/claude',
      ...options.args,
    ];

    const child = docker.spawnInteractive(argv, {
      env: dockerClientEnv(env.values),
      signal: options.signal,
    });

    // Killing the local `docker exec` client alone leaves the remote child running, so the
    // container-side process is signalled too. Fire-and-forget: `kill()` is synchronous by contract.
    const localKill = child.kill.bind(child);
    Object.assign(child, {
      kill: (signal: NodeJS.Signals) => {
        void docker
          .run(
            ['exec', target.containerName, '/usr/local/bin/chatroom-exec-kill', execId, signal],
            {
              timeoutMs: DOCKER_TIMEOUT_MS.oneShot,
            }
          )
          .catch(() => undefined);
        return localKill(signal);
      },
    });

    return child as unknown as SpawnedProcess;
  };
}
