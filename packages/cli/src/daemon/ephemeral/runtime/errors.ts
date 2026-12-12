/**
 * Docker failure mapping.
 *
 * `dockerode` reports transport failures as a Node error code (`ENOENT`,
 * `EACCES`, `ECONNREFUSED`) and API failures as a numeric `statusCode`. This
 * module maps both families to the named causes the CLI prints and adds one
 * actionable hint.
 *
 * A TCP endpoint never prints its authority: the message names the endpoint
 * source instead ("the Docker endpoint from DOCKER_HOST", "from the active
 * Docker context", or "the default Docker endpoint"), so no output can carry
 * a host and port pair.
 */

import type { FleetCause } from '../protocol.js';
import type { DockerEndpoint } from './endpoint.js';

export class FleetCauseError extends Error {
  cause: FleetCause;
  hints: string[];

  constructor(cause: FleetCause, message: string, hints: string | string[] = []) {
    super(message);
    this.name = 'FleetCauseError';
    this.cause = cause;
    this.hints = typeof hints === 'string' ? [hints] : hints;
  }
}

function endpointLabel(endpoint: DockerEndpoint): string {
  if (endpoint.kind === 'unix') return endpoint.path;
  switch (endpoint.source) {
    case 'context':
      return 'the Docker endpoint from the active Docker context';
    case 'default':
      return 'the default Docker endpoint';
    default:
      return 'the Docker endpoint from DOCKER_HOST';
  }
}

// fallow-ignore-next-line complexity
function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  const code = (error as { code: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

// fallow-ignore-next-line complexity
function errorStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('statusCode' in error)) return undefined;
  const status = (error as { statusCode: unknown }).statusCode;
  return typeof status === 'number' ? status : undefined;
}

// fallow-ignore-next-line complexity
function errorReason(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('reason' in error)) return undefined;
  const reason = (error as { reason: unknown }).reason;
  return typeof reason === 'string' && reason.length > 0 ? reason : undefined;
}

/** Map a dockerode or transport failure to a named fleet cause. */
// fallow-ignore-next-line complexity
export function mapDockerError(error: unknown, endpoint: DockerEndpoint): FleetCauseError {
  const target = endpointLabel(endpoint);
  const code = errorCode(error);

  if (code === 'ENOENT') {
    return new FleetCauseError('docker-unavailable', `No Docker socket at ${target}.`, [
      'Start Docker Desktop, OrbStack, Colima, or Docker Engine and retry.',
    ]);
  }
  if (code === 'EACCES') {
    return new FleetCauseError(
      'docker-socket-denied',
      `The Docker socket is not permitted for this user: ${target}.`,
      ['Check the ownership and mode of the Docker socket.']
    );
  }
  if (code === 'ECONNREFUSED' || code === 'EPIPE') {
    return new FleetCauseError('docker-unavailable', `Docker is not running at ${target}.`, [
      'Start Docker Desktop, OrbStack, Colima, or Docker Engine and retry.',
    ]);
  }

  const status = errorStatus(error);
  const reason = errorReason(error);
  if (status === 404) {
    return new FleetCauseError('unknown-machine', 'No ephemeral machine matches that id.', [
      'Run: chatroom ephemeral machine list',
    ]);
  }
  if (status === 409) {
    return new FleetCauseError('machine-stopped', 'The ephemeral machine is not running.', [
      'Run: chatroom ephemeral machine list',
    ]);
  }
  if (status !== undefined) {
    const detail = reason ? `: ${reason}` : '';
    return new FleetCauseError('docker-api-error', `Docker API error (status ${status})${detail}.`);
  }

  // A TCP endpoint may appear in a transport message. Keep the message generic.
  const detail = endpoint.kind === 'unix' && error instanceof Error ? `: ${error.message}` : '';
  return new FleetCauseError('docker-api-error', `Docker request failed${detail}.`, [
    'Check that Docker is running and retry.',
  ]);
}

/**
 * One image download failure. `detail` names the stage that failed. The message
 * never carries raw registry text, which can include an auth challenge.
 */
export function imagePullFailure(ref: string, detail: string): FleetCauseError {
  return new FleetCauseError(
    'image-pull-failed',
    `The machine image could not be downloaded: ${ref}`,
    [
      detail,
      'Check the host network and access to the image registry, then retry.',
      'For an offline build, run: pnpm --filter chatroom-cli ephemeral:image',
    ]
  );
}
