/**
 * Read the identity that the host injects into an ephemeral machine.
 *
 * The machine credential is a read-only file, never an environment value. The
 * backend URL, image and creation time are non-secret environment values. The
 * machine id is the container hostname: Docker sets it to the first 12
 * characters of the container id, which is exactly the id the host minted the
 * credential for. `CHATROOM_MACHINE_ID` is a test and local override. Production
 * leaves it unset, so the container hostname remains the id source.
 *
 * `isContainerMode` is the only branch the daemon entry needs. A process with
 * no credential file path is an ordinary host daemon, not a container daemon.
 */

import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';

import { CONTAINER_ENV } from '../ephemeral/paths.js';

export interface ContainerIdentity {
  credential: string;
  machineId: string;
  image?: string;
  createdAt?: number;
  convexUrl: string;
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed.length === 0 ? undefined : trimmed;
}

/** True when the process was started by the host as an ephemeral machine. */
export function isContainerMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return nonEmpty(env[CONTAINER_ENV.credentialFile]) !== undefined;
}

/** A credential-file read that the container daemon can retry while a mount settles. */
export class ContainerIdentityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ContainerIdentityError';
  }
}

function readCredential(path: string): string {
  let value: string;
  try {
    value = readFileSync(path, 'utf8').trim();
  } catch {
    throw new ContainerIdentityError(`Cannot read the machine credential file at ${path}.`);
  }
  if (value.length === 0) {
    throw new ContainerIdentityError(`The machine credential file at ${path} is empty.`);
  }
  return value;
}

function readCreatedAt(raw: string | undefined): number | undefined {
  const value = nonEmpty(raw);
  if (value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/** Read the container identity. Returns null outside container mode. */
// fallow-ignore-next-line complexity
export function readContainerIdentity(
  env: NodeJS.ProcessEnv = process.env
): ContainerIdentity | null {
  const credentialFile = nonEmpty(env[CONTAINER_ENV.credentialFile]);
  if (credentialFile === undefined) return null;

  const credential = readCredential(credentialFile);
  const machineId = nonEmpty(env['CHATROOM_MACHINE_ID']) ?? nonEmpty(hostname());
  if (machineId === undefined) {
    throw new Error('The container daemon cannot determine its machine id.');
  }
  const convexUrl = nonEmpty(env[CONTAINER_ENV.convexUrl]);
  if (convexUrl === undefined) {
    throw new Error('CHATROOM_CONVEX_URL is required inside an ephemeral machine.');
  }

  const image = nonEmpty(env[CONTAINER_ENV.image]);
  const createdAt = readCreatedAt(env[CONTAINER_ENV.createdAt]);
  return {
    credential,
    machineId,
    convexUrl,
    ...(image === undefined ? {} : { image }),
    ...(createdAt === undefined ? {} : { createdAt }),
  };
}
