/**
 * Pre-turn proof that a room container can run the harness it is asked to run.
 *
 * A container created from an image older than container-harness support lacks the
 * `chatroom-exec` helpers; an image built without a harness CLI lacks its binary. Both are refused
 * here, naming the container (and the image) and telling the user how to recover, instead of
 * surfacing an opaque `docker exec` failure inside the turn.
 */

import type { BreakoutSupportedHarness } from '@workspace/backend/src/domain/entities/breakout-room.js';

import { BreakoutRuntimeError } from './breakout-errors.js';
import { DOCKER_TIMEOUT_MS, type DockerCli } from './docker-cli.js';
import { CONTAINER_EXEC_KILL, CONTAINER_EXEC_WRAPPER } from './docker-exec-launcher.js';

export interface ContainerHarnessProbe {
  /** The harness the container is being checked for; only used in refusal copy. */
  harness: BreakoutSupportedHarness;
  /** The executable the harness needs on the container's PATH, e.g. `opencode`. */
  binary: string;
}

/** True when `argv` runs in the container and exits 0. */
async function runsInContainer(
  docker: DockerCli,
  containerName: string,
  argv: readonly string[]
): Promise<boolean> {
  const result = await docker.run(['exec', containerName, ...argv], {
    timeoutMs: DOCKER_TIMEOUT_MS.oneShot,
  });
  return result.exitCode === 0;
}

/** The image the container was created from, for refusal copy. Best effort: the container name. */
async function containerImage(docker: DockerCli, containerName: string): Promise<string> {
  const result = await docker.run(['inspect', '--format', '{{.Config.Image}}', containerName], {
    timeoutMs: DOCKER_TIMEOUT_MS.inspect,
  });
  const image = result.stdout.trim();
  return result.exitCode === 0 && image.length > 0 ? image : containerName;
}

/**
 * Refuses a container that cannot run the harness. Helpers first: a container created before
 * container-harness support is also missing the binary, and the helper message is the actionable one.
 *
 * Not memoised: containers are never recreated, and two `docker exec` probes per turn keep the
 * refusal truthful if an operator mutates a container.
 */
export async function assertContainerHarnessReady(
  docker: DockerCli,
  containerName: string,
  probe: ContainerHarnessProbe
): Promise<void> {
  const helpers = await runsInContainer(docker, containerName, [
    'sh',
    '-c',
    `test -x ${CONTAINER_EXEC_WRAPPER} && test -x ${CONTAINER_EXEC_KILL}`,
  ]);
  if (!helpers) {
    throw new BreakoutRuntimeError(
      'BREAKOUT_CONTAINER_START_FAILED',
      `Room container ${containerName} has no container exec helper (it was created before container harnesses were supported). Retire the room and create it again.`
    );
  }
  const hasBinary = await runsInContainer(docker, containerName, [
    'sh',
    '-c',
    `command -v ${probe.binary} >/dev/null 2>&1`,
  ]);
  if (!hasBinary) {
    throw new BreakoutRuntimeError(
      'BREAKOUT_HARNESS_UNSUPPORTED',
      `Room container ${containerName} runs image ${await containerImage(docker, containerName)}, which has no ${probe.binary} binary; ${probe.harness} cannot run in it. Retire the room and create it again.`
    );
  }
}
