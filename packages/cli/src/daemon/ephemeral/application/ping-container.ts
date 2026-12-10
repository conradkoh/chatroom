/**
 * Ping one container.
 *
 * Success means the chatroom CLI inside the container answered with the
 * credential the daemon minted for that exact container. A reply from Docker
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
import { FleetCauseError } from '../runtime/errors.js';
import { isFleetContainer } from '../runtime/runtime-port.js';
import { readFleetState } from '../state/state-store.js';

async function expectedCredential(
  containerId: string,
  homeDir: string | undefined
): Promise<string | null> {
  const { state } = await readFleetState(homeDir);
  const record = state.containers[containerId];
  if (record) return readCredential(record.credentialId, homeDir);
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

/** Send one authenticated probe and return the in-container version and round trip. */
// fallow-ignore-next-line complexity
export async function pingContainer(
  deps: DaemonDeps,
  input: { containerId: string },
  now: () => number = () => performance.now()
): Promise<PingView> {
  const runtime = await deps.runtime.inspect(input.containerId);
  if (runtime === null) {
    throw new FleetCauseError('unknown-container', `No container matches ${input.containerId}.`, [
      'Run: chatroom ephemeral container list',
    ]);
  }
  if (!isFleetContainer(runtime)) {
    throw new FleetCauseError(
      'unknown-container',
      `Container ${shortIdOf(input.containerId)} is not a fleet container.`,
      ['Run: chatroom ephemeral container list']
    );
  }
  if (runtime.status !== 'running') {
    throw new FleetCauseError(
      'container-stopped',
      `Container ${shortIdOf(input.containerId)} is not running (state ${runtime.status}).`,
      [
        'Run: chatroom ephemeral container delete --container-id=<id>',
        'Then create a new container.',
      ]
    );
  }

  const expected =
    (await expectedCredential(input.containerId, deps.homeDir)) ??
    (await expectedCredentialFromMount(runtime.credentialHostPath));
  if (expected === null) {
    throw new FleetCauseError(
      'rejected-handshake',
      'The fleet has no credential record for that container.',
      ['Delete the container and create a new one.']
    );
  }

  const started = now();
  const { stdout } = await deps.runtime.execProbe(input.containerId);
  const elapsed = now() - started;

  const response = parseProbeResponse(stdout);
  if (response.error !== undefined) {
    throw new FleetCauseError(
      'rejected-handshake',
      `The in-container probe reported: ${response.error}`,
      ['Delete the container and create a new one.']
    );
  }
  if (!credentialsEqual(response.credential, expected)) {
    throw new FleetCauseError('rejected-handshake', 'The container rejected the fleet handshake.', [
      'Delete the container and create a new one.',
    ]);
  }
  if (response.pong !== true || response.version === undefined) {
    throw new FleetCauseError('rejected-handshake', 'The container did not answer the probe.', [
      'Check the fleet log.',
    ]);
  }

  return {
    containerId: input.containerId,
    shortId: shortIdOf(input.containerId),
    version: response.version,
    image: runtime.image,
    rttMs: Math.max(0, Math.round(elapsed)),
    versionMismatch: response.version !== getVersion(),
  };
}
