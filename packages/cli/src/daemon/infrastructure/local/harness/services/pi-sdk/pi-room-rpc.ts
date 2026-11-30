/**
 * The container half of a pi-sdk turn.
 *
 * A breakout room runs the room image, which ships the Pi CLI, so a room's Pi is a `docker exec -i`
 * child inside the room container speaking Pi's JSONL RPC. Everything a room needs before that
 * child starts lives here — the provider credential refusal, the container, the harness binary —
 * so the host/container split of the service is visible by reading this file next to it. The host
 * spawn (the in-process SDK on this machine) stays in `pi-sdk-agent-service.ts`.
 */

import type { ChildProcessWithoutNullStreams } from 'node:child_process';

import type { PiThinkingLevel } from './pure.js';
import { buildAgentSpawnEnv } from '../../../../../../infrastructure/convex/spawn-env.js';
import { assertContainerHarnessReady } from '../../../breakout/breakout-container-preflight.js';
import { assertBreakoutHarnessCredential } from '../../../breakout/breakout-exec-env.js';
import type {
  BreakoutExecTarget,
  BreakoutExecTargetResolver,
} from '../../../breakout/breakout-exec-target.js';
import type { DockerCli } from '../../../breakout/docker-cli.js';
import { createDockerExecSpawner } from '../../../breakout/docker-exec-launcher.js';

/** The room image's Pi CLI (P3 links `/usr/local/bin/pi` to the bundled CLI). */
export const PI_BINARY = 'pi';

/**
 * `--mode rpc` speaks JSONL on stdin/stdout; `--no-session` keeps the conversation in memory so no
 * session file lands in the room and continuity is the live process, matching the host SDK path's
 * `deferInitialTurn`/`resumeTurn`.
 */
const PI_RPC_ARGS = ['--mode', 'rpc', '--no-session'] as const;

/** The `pi` argv for a room: the model, the optional thinking level, then the role system prompt. */
function buildPiRpcArgv(args: {
  model: string;
  thinking?: PiThinkingLevel | undefined;
  systemPrompt: string;
}): string[] {
  const argv = [PI_BINARY, ...PI_RPC_ARGS, '--model', args.model];
  if (args.thinking) argv.push('--thinking', args.thinking);
  argv.push('--system-prompt', args.systemPrompt);
  return argv;
}

/**
 * Everything a room turn needs before Pi starts, in refusal order: the provider credential (before
 * the container is provisioned, so a credential-less machine fails before an image pull), the
 * container itself, then the container's `pi` binary. Null means a host turn.
 */
export async function openPiRoom(args: {
  resolver: BreakoutExecTargetResolver;
  docker: DockerCli;
  chatroomId: string;
  workingDir: string;
}): Promise<BreakoutExecTarget | null> {
  const target = await args.resolver.resolve(args.chatroomId, args.workingDir);
  if (!target) return null;
  assertBreakoutHarnessCredential(target.credentials, 'pi-sdk');
  await target.ensureRunning();
  await assertContainerHarnessReady(args.docker, target.containerName, {
    harness: 'pi-sdk',
    binary: PI_BINARY,
  });
  return target;
}

/**
 * The room's Pi RPC child. The launcher maps the host cwd under `/workspace`, puts only env names
 * in argv (`-e OPENCODE_API_KEY`, …) with the values in the docker client's own environment, and
 * patches `kill()` so it signals the container-side process too.
 */
export function spawnRoomPi(args: {
  docker: DockerCli;
  target: BreakoutExecTarget;
  workingDir: string;
  resolvedConvexUrl: string;
  model: string;
  thinking?: PiThinkingLevel | undefined;
  systemPrompt: string;
}): ChildProcessWithoutNullStreams {
  return createDockerExecSpawner(args.docker, args.target, {
    harness: 'pi-sdk',
    sdkEnv: buildAgentSpawnEnv(args.resolvedConvexUrl),
    cwdHostPath: args.workingDir,
    argv: buildPiRpcArgv({
      model: args.model,
      ...(args.thinking ? { thinking: args.thinking } : {}),
      systemPrompt: args.systemPrompt,
    }),
  });
}
