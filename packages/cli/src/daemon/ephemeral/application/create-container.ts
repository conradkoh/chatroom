/**
 * Create one fleet container.
 *
 * Order is the security contract:
 *
 * 1. The image must exist.
 * 2. The stable fleet id is persisted, then Docker creates the container. Docker
 *    accepts a missing bind source at create time.
 * 3. The credential file is minted at the exact mount source. Docker would
 *    create a *directory* at a missing source on start, so `start` is allowed
 *    only after the path is a regular file.
 * 4. The daemon polls one probe until the in-container CLI answers with the
 *    matching credential.
 *
 * A failure after create stops and removes the container and revokes the
 * credential, so a failed create leaves no trace.
 */

import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';

import {
  credentialsEqual,
  prepareCredentialPath,
  revokeCredential,
  writePreparedCredential,
} from '../credentials/credential-store.js';
import type { DaemonDeps } from '../deps.js';
import { CREDENTIAL_MOUNT_PATH } from '../paths.js';
import { parseProbeResponse } from '../probe/probe-protocol.js';
import { shortIdOf } from '../protocol.js';
import type { CreateView } from '../protocol.js';
import { FleetCauseError } from '../runtime/errors.js';
import type { ContainerRuntime } from '../runtime/runtime-port.js';
import { ensureFleetId, updateFleetState } from '../state/state-store.js';

const DEFAULT_HANDSHAKE_TIMEOUT_MS = 15_000;
const DEFAULT_POLL_INTERVAL_MS = 250;

export interface CreateContainerOptions {
  handshakeTimeoutMs?: number;
  pollIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

async function assertRegularFile(path: string): Promise<void> {
  let stat: Awaited<ReturnType<typeof fs.stat>>;
  try {
    stat = await fs.stat(path);
  } catch {
    throw new FleetCauseError(
      'state-unreadable',
      'The credential file is missing before container start.',
      ['Retry the create. If it fails again, check the fleet directory.']
    );
  }
  if (!stat.isFile()) {
    throw new FleetCauseError(
      'state-unreadable',
      'The credential path is not a regular file before container start.',
      ['Remove the path and retry the create.']
    );
  }
}

async function rollback(
  runtime: ContainerRuntime,
  containerId: string,
  credentialId: string,
  homeDir: string | undefined
): Promise<void> {
  try {
    await runtime.stop(containerId);
  } catch {
    // The container may never have started.
  }
  try {
    await runtime.remove(containerId);
  } catch {
    // Best effort: the original failure is the cause the caller reports.
  }
  try {
    await revokeCredential(credentialId, homeDir);
  } catch {
    // Best effort.
  }
}

// fallow-ignore-next-line complexity
async function waitForHandshake(
  runtime: ContainerRuntime,
  containerId: string,
  credential: string,
  warnings: string[],
  options: Required<CreateContainerOptions>
): Promise<void> {
  const deadline = options.now() + options.handshakeTimeoutMs;

  for (;;) {
    try {
      const { stdout } = await runtime.execProbe(containerId);
      const response = parseProbeResponse(stdout);
      if (response.error !== undefined) {
        throw new FleetCauseError(
          'rejected-handshake',
          `The in-container probe reported: ${response.error}`,
          ['Delete the container and create a new one.']
        );
      }
      if (response.pong === true && credentialsEqual(response.credential, credential)) {
        return;
      }
      if (response.credential !== undefined && !credentialsEqual(response.credential, credential)) {
        throw new FleetCauseError(
          'rejected-handshake',
          'The container answered with a different credential.',
          ['Delete the container and create a new one.']
        );
      }
    } catch (error) {
      if (error instanceof FleetCauseError && error.cause === 'rejected-handshake') throw error;
      warnings.push((error as Error).message);
    }

    if (options.now() >= deadline) {
      throw new FleetCauseError(
        'handshake-timeout',
        'The chatroom CLI in the container did not answer in time.',
        ['Run: chatroom ephemeral container ping --container-id=<id>', 'Check the fleet log.']
      );
    }
    await options.sleep(options.pollIntervalMs);
  }
}

/** Create one container and return its view after a successful handshake. */
// fallow-ignore-next-line complexity
export async function createContainer(
  deps: DaemonDeps,
  input: { image: string; type: 'docker' },
  overrides: CreateContainerOptions = {}
): Promise<CreateView> {
  const options: Required<CreateContainerOptions> = {
    handshakeTimeoutMs: overrides.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS,
    pollIntervalMs: overrides.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
    sleep: overrides.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    now: overrides.now ?? (() => Date.now()),
  };

  if (!(await deps.runtime.imageExists(input.image))) {
    throw new FleetCauseError('image-missing', `The fleet image is not present: ${input.image}`, [
      'Run: pnpm --filter chatroom-cli ephemeral:image',
    ]);
  }

  const fleetId = await ensureFleetId(deps.homeDir);
  const credentialId = randomUUID();
  let hostPath: string;
  try {
    hostPath = await prepareCredentialPath(credentialId, deps.homeDir);
  } catch (error) {
    throw new FleetCauseError(
      'state-unreadable',
      `Cannot prepare the credential file: ${(error as Error).message}`,
      ['Check the fleet directory and retry the create.']
    );
  }

  let id: string;
  try {
    ({ id } = await deps.runtime.create({
      image: input.image,
      fleetId,
      credential: { hostPath, target: CREDENTIAL_MOUNT_PATH },
    }));
  } catch (error) {
    await revokeCredential(credentialId, deps.homeDir).catch(() => undefined);
    throw error;
  }

  const createdAt = new Date().toISOString();
  const warnings: string[] = [];

  try {
    let credential: string;
    try {
      // The value is written between create and start. Docker only needed the
      // path to exist; the container must never start without the value.
      credential = await writePreparedCredential(credentialId, deps.homeDir);
      await assertRegularFile(hostPath);
    } catch (error) {
      if (error instanceof FleetCauseError) throw error;
      throw new FleetCauseError(
        'state-unreadable',
        `Cannot write the credential file: ${(error as Error).message}`,
        ['Check the fleet directory and retry the create.']
      );
    }
    await deps.runtime.start(id);
    await waitForHandshake(deps.runtime, id, credential, warnings, options);
  } catch (error) {
    for (const warning of warnings) deps.warn?.(warning);
    await rollback(deps.runtime, id, credentialId, deps.homeDir);
    throw error;
  }

  try {
    await updateFleetState((state) => {
      state.containers[id] = {
        id,
        type: 'docker',
        image: input.image,
        createdAt,
        recordedState: 'running',
        recordedAt: new Date().toISOString(),
        credentialId,
      };
      return state;
    }, deps.homeDir);
  } catch (error) {
    // The record write is part of create. If it fails, R2 still requires that
    // no half-created container or credential survives.
    await rollback(deps.runtime, id, credentialId, deps.homeDir);
    if (error instanceof FleetCauseError) throw error;
    throw new FleetCauseError(
      'state-unreadable',
      `Cannot write the fleet state: ${(error as Error).message}`,
      ['Check the fleet directory and retry the create.']
    );
  }

  return {
    id,
    shortId: shortIdOf(id),
    type: 'docker',
    state: 'running',
    image: input.image,
    createdAt,
  };
}
