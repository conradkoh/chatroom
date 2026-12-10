/**
 * Fleet request dispatch.
 *
 * One operation per request. Every failure becomes a named cause with a human
 * message and, when useful, one suggestion. A malformed request becomes
 * `protocol-error`; nothing throws out of the dispatcher.
 */

import { getVersion } from '../../../version.js';
import { createContainer } from '../application/create-container.js';
import { stopAllAndMarkStopped } from '../application/daemon-lifecycle.js';
import { deleteContainer } from '../application/delete-container.js';
import { listFleetContainers } from '../application/list-containers.js';
import { pingContainer } from '../application/ping-container.js';
import type { DaemonDeps } from '../deps.js';
import { fleetImageRef } from '../image.js';
import { socketPath, fleetDir } from '../paths.js';
import type { DaemonStatusView, FleetRequest, FleetResponse } from '../protocol.js';
import { FleetProtocolError } from '../protocol.js';
import { FleetCauseError } from '../runtime/errors.js';
import { readFleetState } from '../state/state-store.js';

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || value.length === 0) {
    throw new FleetCauseError('protocol-error', `Request argument "${key}" is required.`);
  }
  return value;
}

async function status(deps: DaemonDeps): Promise<DaemonStatusView> {
  const { state } = await readFleetState(deps.homeDir);
  return {
    running: true,
    pid: process.pid,
    channel: socketPath(deps.homeDir),
    stateDir: fleetDir(deps.homeDir),
    containers: Object.keys(state.containers).length,
  };
}

// fallow-ignore-next-line complexity
async function runOperation(deps: DaemonDeps, request: FleetRequest): Promise<unknown> {
  const args = asRecord(request.args);
  switch (request.op) {
    case 'status':
      return status(deps);
    case 'create': {
      const type = args['type'] ?? 'docker';
      if (type !== 'docker') {
        throw new FleetCauseError('protocol-error', 'Unsupported container type.');
      }
      const image = args['image'] ?? fleetImageRef(getVersion());
      if (typeof image !== 'string') {
        throw new FleetCauseError('protocol-error', 'The image reference must be a string.');
      }
      return createContainer(deps, { image, type });
    }
    case 'list':
      return listFleetContainers(deps);
    case 'ping':
      return pingContainer(deps, { containerId: requireString(args, 'containerId') });
    case 'delete':
      return deleteContainer(deps, { containerId: requireString(args, 'containerId') });
    case 'shutdown': {
      const stopped = await stopAllAndMarkStopped(deps);
      deps.requestShutdown?.();
      return { stopped };
    }
  }
}

function toCause(error: unknown): FleetCauseError {
  if (error instanceof FleetCauseError) return error;
  if (error instanceof FleetProtocolError) {
    return new FleetCauseError('protocol-error', error.message);
  }
  return new FleetCauseError('docker-api-error', (error as Error).message);
}

/** Execute one request and always return a protocol response. */
export async function dispatch(deps: DaemonDeps, request: FleetRequest): Promise<FleetResponse> {
  try {
    const result = await runOperation(deps, request);
    return { v: 1, id: request.id, ok: true, result };
  } catch (error) {
    const cause = toCause(error);
    return {
      v: 1,
      id: request.id,
      ok: false,
      error: {
        cause: cause.cause,
        message: cause.message,
        ...(cause.hints[0] === undefined ? {} : { hint: cause.hints[0] }),
      },
    };
  }
}
