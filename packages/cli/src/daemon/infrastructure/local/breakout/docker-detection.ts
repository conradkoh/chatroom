/**
 * Docker readiness detection — a tagged union with the same shape as harness `DetectionResult`.
 *
 * NotInstalled   the binary is absent; nothing to retry
 * EngineDown     the binary exists but the engine is unreachable, or `info` timed out
 * Ready          the engine answered; carries the server version and OS for the capability report
 * DetectionError an unexpected failure (unparseable output) — reported as `unknown`
 */

import type { BreakoutDockerCapability } from '@workspace/backend/src/domain/entities/breakout-room.js';

import { DOCKER_TIMEOUT_MS, type DockerCli, type DockerRunResult } from './docker-cli.js';

export type DockerDetection =
  | { readonly _tag: 'NotInstalled' }
  | { readonly _tag: 'EngineDown'; readonly reason: string }
  | { readonly _tag: 'Ready'; readonly serverVersion: string; readonly operatingSystem: string }
  | { readonly _tag: 'DetectionError'; readonly reason: string };

const DockerDetection = {
  NotInstalled: (): DockerDetection => ({ _tag: 'NotInstalled' }),
  EngineDown: (reason: string): DockerDetection => ({ _tag: 'EngineDown', reason }),
  Ready: (serverVersion: string, operatingSystem: string): DockerDetection => ({
    _tag: 'Ready',
    serverVersion,
    operatingSystem,
  }),
  DetectionError: (reason: string): DockerDetection => ({ _tag: 'DetectionError', reason }),
} as const;

const INFO_FORMAT = '{{.ServerVersion}}\t{{.OperatingSystem}}';

/** Maps a finished `docker info` call onto the tri-state. Pure: no I/O. */
function interpretInfo(result: DockerRunResult): DockerDetection {
  if (result.notFound) return DockerDetection.NotInstalled();
  if (result.timedOut) return DockerDetection.EngineDown('timeout');
  if (result.exitCode !== 0) return DockerDetection.EngineDown(failureReason(result));
  return parseInfo(result.stdout);
}

function failureReason(result: DockerRunResult): string {
  return (result.stderr || result.stdout).trim() || `docker info exited ${result.exitCode}`;
}

function parseInfo(stdout: string): DockerDetection {
  const [serverVersion, operatingSystem] = stdout.trim().split('\t');
  if (!serverVersion || !operatingSystem) {
    return DockerDetection.DetectionError('docker info returned an unexpected format');
  }
  return DockerDetection.Ready(serverVersion, operatingSystem);
}

export async function detectDocker(docker: DockerCli): Promise<DockerDetection> {
  if ((await docker.binaryPath()) === null) return DockerDetection.NotInstalled();
  try {
    const result = await docker.run(['info', '--format', INFO_FORMAT], {
      timeoutMs: DOCKER_TIMEOUT_MS.info,
    });
    return interpretInfo(result);
  } catch (error) {
    return DockerDetection.DetectionError(error instanceof Error ? error.message : String(error));
  }
}

/** Capability projection. DetectionError is reported as `unknown`, never as a false negative. */
// One exhaustive arm per tag: the switch is the mapping itself.
// fallow-ignore-next-line complexity
export function toCapabilityDockerState(detection: DockerDetection): BreakoutDockerCapability {
  switch (detection._tag) {
    case 'NotInstalled':
      return { state: 'not_installed' };
    case 'EngineDown':
      return { state: 'engine_down', reason: detection.reason };
    case 'Ready':
      return {
        state: 'ready',
        serverVersion: detection.serverVersion,
        operatingSystem: detection.operatingSystem,
      };
    case 'DetectionError':
      return { state: 'unknown', reason: detection.reason };
  }
}
