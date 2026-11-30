/**
 * The container half of an opencode-sdk turn.
 *
 * A breakout room runs the room image, so its `opencode serve` is a `docker exec` child inside the
 * room container and the daemon dials the loopback port the container publishes. Everything a room
 * needs before the server starts lives here — the credential refusal, the container, the harness
 * binaries, the published port — so the host/container split of the service is visible by reading
 * this file next to it. The host spawn (this machine's own `opencode` on PATH) stays in
 * `opencode-sdk-agent-service.ts`.
 */

import type { ChildProcess } from 'node:child_process';

import { OPENCODE_COMMAND } from './binary-agent-service.js';
import { buildAgentSpawnEnv } from '../../../../../../infrastructure/convex/spawn-env.js';
import { assertContainerHarnessReady } from '../../../breakout/breakout-container-preflight.js';
import {
  BREAKOUT_OPENCODE_CONTAINER_BIND_HOST,
  BREAKOUT_OPENCODE_CONTAINER_PORT,
} from '../../../breakout/breakout-container-runtime.js';
import { assertBreakoutHarnessCredential } from '../../../breakout/breakout-exec-env.js';
import {
  mapHostCwdToContainer,
  type BreakoutExecTarget,
  type BreakoutExecTargetResolver,
} from '../../../breakout/breakout-exec-target.js';
import type { DockerCli } from '../../../breakout/docker-cli.js';
import { createDockerExecSpawner } from '../../../breakout/docker-exec-launcher.js';

/** The `opencode serve` arguments shared by the host spawn and the room container. */
export const OPENCODE_SERVE_ARGS = ['serve', '--print-logs', '--log-level', 'warn'] as const;

/**
 * A room this turn runs in. `clientDirectory` is the `/workspace`-rooted directory every client
 * call addresses; `hostPort` is the loopback port the container's server is published on.
 */
export interface RoomServe {
  target: BreakoutExecTarget;
  hostPort: number;
  clientDirectory: string;
}

/**
 * Everything a room turn needs before the server starts, in refusal order: the provider credential
 * (before the container is provisioned), the container itself, its harness binaries, then the
 * published port. A resolver that answers null for a directory makes it a host turn.
 */
export async function openRoomServe(args: {
  resolver: BreakoutExecTargetResolver;
  docker: DockerCli;
  chatroomId: string;
  workingDir: string;
}): Promise<RoomServe | null> {
  const target = await args.resolver.resolve(args.chatroomId, args.workingDir);
  if (!target) return null;
  // A credential-less machine must fail before the image pull `ensureRunning` can trigger.
  assertBreakoutHarnessCredential(target.credentials, 'opencode-sdk');
  await target.ensureRunning();
  await assertContainerHarnessReady(args.docker, target.containerName, {
    harness: 'opencode-sdk',
    binary: OPENCODE_COMMAND,
  });
  return {
    target,
    hostPort: await target.opencodeHostPort(),
    clientDirectory: mapHostCwdToContainer(target.hostWorkspaceDir, args.workingDir),
  };
}

/** The room's server: `opencode serve` bound where the published loopback port can reach it. */
export function spawnRoomServe(args: {
  docker: DockerCli;
  room: RoomServe;
  workingDir: string;
  resolvedConvexUrl: string;
}): ChildProcess {
  return createDockerExecSpawner(args.docker, args.room.target, {
    harness: 'opencode-sdk',
    sdkEnv: buildAgentSpawnEnv(args.resolvedConvexUrl),
    cwdHostPath: args.workingDir,
    argv: [
      OPENCODE_COMMAND,
      ...OPENCODE_SERVE_ARGS,
      '--hostname',
      BREAKOUT_OPENCODE_CONTAINER_BIND_HOST,
      '--port',
      String(BREAKOUT_OPENCODE_CONTAINER_PORT),
    ],
  });
}
