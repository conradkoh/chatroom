/**
 * Ping one ephemeral machine.
 *
 * Success means the chatroom CLI inside the machine answered with the
 * credential the daemon minted for that exact machine. A reply from Docker
 * or the operating system is not success. The version check is a warning, not
 * a failure.
 */

import * as fs from 'node:fs/promises';

import { getVersion } from '../../../version.js';
import { credentialsEqual, readCredential } from '../credentials/credential-store.js';
import type { DaemonDeps } from '../deps.js';
import { parseProbeResponse } from '../probe/probe-protocol.js';
import type { PingView } from '../protocol.js';
import { shortIdOf } from '../protocol.js';
import { resolveRuntimeId } from './resolve-runtime-id.js';
import { FleetCauseError } from '../runtime/errors.js';
import { isFleetMachineInScope } from '../runtime/runtime-port.js';
import { readFleetState } from '../state/state-store.js';

async function expectedCredential(
  runtimeId: string,
  homeDir: string | undefined,
  convexUrl: string | undefined
): Promise<string | null> {
  const { state } = await readFleetState(homeDir, convexUrl);
  const record = state.machines[runtimeId];
  if (record) return readCredential(record.credentialId, homeDir, convexUrl);
  return null;
}

async function expectedCredentialFromMount(hostPath: string | undefined): Promise<string | null> {
  if (hostPath === undefined) return null;
  try {
    const value = (await fs.readFile(hostPath, 'utf8')).trim();
    return value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

/** Send one authenticated probe and return the in-machine version and round trip. */
// fallow-ignore-next-line complexity
export async function pingMachine(
  deps: DaemonDeps,
  input: { machineId: string },
  now: () => number = () => performance.now()
): Promise<PingView> {
  const { state } = await readFleetState(deps.homeDir, deps.convexUrl);
  const runtimeId = (await resolveRuntimeId(deps, input.machineId)) ?? input.machineId;
  const runtime = await deps.runtime.inspect(runtimeId);
  if (runtime === null) {
    throw new FleetCauseError(
      'unknown-machine',
      `No ephemeral machine matches ${input.machineId}.`,
      ['Run: chatroom ephemeral machine list']
    );
  }
  if (!isFleetMachineInScope(runtime, state.fleetId)) {
    throw new FleetCauseError(
      'unknown-machine',
      `Ephemeral machine ${shortIdOf(runtimeId)} is not a fleet machine in this scope.`,
      ['Run: chatroom ephemeral machine list']
    );
  }
  if (runtime.status !== 'running') {
    throw new FleetCauseError(
      'machine-stopped',
      `Ephemeral machine ${shortIdOf(runtimeId)} is not running (state ${runtime.status}).`,
      [
        'Run: chatroom ephemeral machine delete --machine-id=<id>',
        'Then create a new ephemeral machine.',
      ]
    );
  }

  const expected =
    (await expectedCredential(runtimeId, deps.homeDir, deps.convexUrl)) ??
    (await expectedCredentialFromMount(runtime.credentialHostPath));
  if (expected === null) {
    throw new FleetCauseError(
      'rejected-handshake',
      'The fleet has no credential record for that ephemeral machine.',
      ['Delete the ephemeral machine and create a new one.']
    );
  }

  const started = now();
  const { stdout } = await deps.runtime.execProbe(runtimeId);
  const elapsed = now() - started;

  const response = parseProbeResponse(stdout);
  if (response.error !== undefined) {
    throw new FleetCauseError(
      'rejected-handshake',
      `The probe in the ephemeral machine reported: ${response.error}`,
      ['Delete the ephemeral machine and create a new one.']
    );
  }
  if (!credentialsEqual(response.credential, expected)) {
    throw new FleetCauseError(
      'rejected-handshake',
      'The ephemeral machine rejected the fleet handshake.',
      ['Delete the ephemeral machine and create a new one.']
    );
  }
  if (response.pong !== true || response.version === undefined) {
    throw new FleetCauseError(
      'rejected-handshake',
      'The ephemeral machine did not answer the probe.',
      ['Check the fleet log.']
    );
  }

  return {
    machineId: shortIdOf(runtimeId),
    runtimeId,
    version: response.version,
    image: runtime.image,
    rttMs: Math.max(0, Math.round(elapsed)),
    versionMismatch: response.version !== getVersion(),
  };
}
