/**
 * Fleet request dispatch.
 *
 * One operation per request. Every failure becomes a named cause with a human
 * message and, when useful, one suggestion. A malformed request becomes
 * `protocol-error`; nothing throws out of the dispatcher.
 */

import { randomUUID } from 'node:crypto';

import { getVersion } from '../../../version.js';
import { createMachine } from '../application/create-machine.js';
import { stopAllAndMarkStopped } from '../application/daemon-lifecycle.js';
import { deleteMachine } from '../application/delete-machine.js';
import { listFleetMachines } from '../application/list-machines.js';
import { pingMachine } from '../application/ping-machine.js';
import type { DaemonDeps } from '../deps.js';
import { fleetImageRef } from '../image.js';
import { WORKSPACE_MOUNT_PATH, socketPath, fleetDir, workspaceDirForChatroom } from '../paths.js';
import type { DaemonStatusView, FleetOpArgs, FleetRequest, FleetResponse } from '../protocol.js';
import { FleetProtocolError, PROTOCOL_VERSION } from '../protocol.js';
import { FleetCauseError } from '../runtime/errors.js';
import { readFleetState } from '../state/state-store.js';

async function status(deps: DaemonDeps): Promise<DaemonStatusView> {
  const { state } = await readFleetState(deps.homeDir, deps.convexUrl);
  return {
    running: true,
    pid: process.pid,
    channel: socketPath(deps.homeDir, deps.convexUrl),
    stateDir: fleetDir(deps.homeDir, deps.convexUrl),
    machines: Object.keys(state.machines).length,
  };
}

// fallow-ignore-next-line complexity
function createFromArgs(
  deps: DaemonDeps,
  args: FleetOpArgs<'create'>
): ReturnType<typeof createMachine> {
  const { credentialClient, registrationProbe } = deps;
  if (credentialClient === undefined || registrationProbe === undefined) {
    throw new FleetCauseError(
      'backend-unavailable',
      'The fleet daemon has no backend credential client.',
      [
        'Restart the fleet daemon: chatroom ephemeral daemon stop && chatroom ephemeral daemon start',
      ]
    );
  }
  const workspaceKey = args.fromDir === undefined ? undefined : randomUUID();
  return createMachine(
    { ...deps, credentialClient, registrationProbe },
    {
      image: args.image ?? fleetImageRef(getVersion()),
      type: args.type ?? 'docker',
    },
    workspaceKey === undefined || args.fromDir === undefined
      ? {}
      : {
          fromDir: {
            sourceDir: args.fromDir,
            targetDir: workspaceDirForChatroom(workspaceKey, deps.homeDir, deps.convexUrl),
          },
          workspaceTarget: WORKSPACE_MOUNT_PATH,
          ephemeralChatroomId: workspaceKey,
        }
  );
}

async function shutdown(deps: DaemonDeps): Promise<{ stopped: number }> {
  const stopped = await stopAllAndMarkStopped(deps);
  deps.requestShutdown?.();
  return { stopped };
}

// A single switch over the operation union is the dispatcher's whole job.
// fallow-ignore-next-line complexity
async function runOperation(deps: DaemonDeps, request: FleetRequest): Promise<unknown> {
  switch (request.op) {
    case 'status':
      return status(deps);
    case 'create':
      return createFromArgs(deps, request.args);
    case 'list':
      return listFleetMachines(deps);
    case 'ping':
      return pingMachine(deps, { machineId: request.args.machineId });
    case 'delete':
      return deleteMachine(deps, { machineId: request.args.machineId });
    case 'shutdown':
      return shutdown(deps);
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
    return { v: PROTOCOL_VERSION, id: request.id, ok: true, result };
  } catch (error) {
    const cause = toCause(error);
    return {
      v: PROTOCOL_VERSION,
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
