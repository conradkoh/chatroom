/**
 * The real container runtime adapter.
 *
 * Every Docker call goes through here. Transport and API failures are mapped
 * to named causes with `mapDockerError`; nothing above this file sees a
 * dockerode error.
 *
 * Three read-only binds carry the probe credential, the machine credential and,
 * when the host has one, the host GitHub token. No port is published and no
 * network mode is set. `start` refuses to run when any host source is not a
 * regular file, because Docker would otherwise create a directory at the
 * missing source and the mount could never carry the credential. The image
 * supplies the command, and the environment carries only non-secret values.
 */

import { stat } from 'node:fs/promises';
import { Writable } from 'node:stream';
import type { Duplex, Readable } from 'node:stream';

import Docker from 'dockerode';
import type { ContainerCreateOptions } from 'dockerode';

import {
  AUTH_CREDENTIAL_MOUNT_PATH,
  CREDENTIAL_MOUNT_PATH,
  GITHUB_TOKEN_MOUNT_PATH,
} from '../paths.js';
import { resolveDockerEndpoint } from './endpoint.js';
import type { DockerEndpoint } from './endpoint.js';
import { FleetCauseError, imagePullFailure, mapDockerError } from './errors.js';
import { FLEET_ID_LABEL, FLEET_MANAGED_LABEL, FLEET_MANAGED_VALUE } from './runtime-port.js';
import type {
  ContainerRuntime,
  CreateContainerInput,
  FleetRuntimeMachine,
  RuntimeStatus,
} from './runtime-port.js';

const PROBE_TIMEOUT_MS = 15_000;
const STOP_GRACE_SECONDS = 5;
const IMAGE_PULL_TIMEOUT_MS = 6 * 60_000;

/**
 * The part of one Docker pull progress line that this adapter reads. Docker
 * reports a registry failure as a line with an `error` field and does not fail
 * the request, so the drain must check for it.
 */
interface PullProgressLine {
  error?: string;
}

function isStatus(error: unknown, status: number): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'statusCode' in error &&
    (error as { statusCode: unknown }).statusCode === status
  );
}

function toStatus(state: string): RuntimeStatus {
  return state === 'running' ? 'running' : 'exited';
}

/** Build the dockerode client options for one endpoint. */
// fallow-ignore-next-line complexity
export function dockerConnectionOptions(endpoint: DockerEndpoint): Docker.DockerOptions {
  if (endpoint.kind === 'unix') return { socketPath: endpoint.path };
  const url = new URL(endpoint.url.replace(/^tcp:/, 'http:'));
  // The resolver rejects every other scheme. Check again here so a hand-built
  // endpoint can never turn into an unintended transport.
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new FleetCauseError(
      'docker-unavailable',
      'The Docker endpoint scheme is not supported.',
      ['Set DOCKER_HOST to unix://, tcp://, http:// or https://, or unset it.']
    );
  }
  return {
    host: url.hostname,
    port: url.port.length > 0 ? Number(url.port) : 2375,
    protocol: url.protocol === 'https:' ? 'https' : 'http',
  };
}

// fallow-ignore-next-line complexity
function mountField(mounts: readonly { Destination?: string; Source?: string }[] | undefined): {
  credentialHostPath?: string;
  authCredentialHostPath?: string;
  githubTokenHostPath?: string;
} {
  const credential = mounts?.find((mount) => mount.Destination === CREDENTIAL_MOUNT_PATH)?.Source;
  const auth = mounts?.find((mount) => mount.Destination === AUTH_CREDENTIAL_MOUNT_PATH)?.Source;
  const github = mounts?.find((mount) => mount.Destination === GITHUB_TOKEN_MOUNT_PATH)?.Source;
  return {
    ...(credential === undefined ? {} : { credentialHostPath: credential }),
    ...(auth === undefined ? {} : { authCredentialHostPath: auth }),
    ...(github === undefined ? {} : { githubTokenHostPath: github }),
  };
}

export function createDockerodeRuntime(
  endpoint: DockerEndpoint = resolveDockerEndpoint()
): ContainerRuntime {
  const docker = new Docker(dockerConnectionOptions(endpoint));
  const mountSources = new Map<string, string[]>();

  function map(error: unknown): never {
    if (error instanceof FleetCauseError) throw error;
    throw mapDockerError(error, endpoint);
  }

  async function listFleetMachines(fleetId?: string): Promise<FleetRuntimeMachine[]> {
    try {
      const label = [`${FLEET_MANAGED_LABEL}=${FLEET_MANAGED_VALUE}`];
      if (fleetId !== undefined) label.push(`${FLEET_ID_LABEL}=${fleetId}`);
      const list = await docker.listContainers({
        all: true,
        filters: { label },
      });
      return list.map((info) => ({
        id: info.Id,
        image: info.Image,
        createdAt: new Date(info.Created * 1000).toISOString(),
        status: toStatus(info.State),
        labels: info.Labels ?? {},
        ...mountField(info.Mounts),
      }));
    } catch (error) {
      map(error);
    }
  }

  async function create(input: CreateContainerInput): Promise<{ id: string }> {
    const mounts: Docker.MountSettings[] = [
      {
        Type: 'bind',
        Source: input.credential.hostPath,
        Target: input.credential.target,
        ReadOnly: true,
      },
      {
        Type: 'bind',
        Source: input.authCredential.hostPath,
        Target: input.authCredential.target,
        ReadOnly: true,
      },
    ];
    if (input.githubToken !== undefined) {
      mounts.push({
        Type: 'bind',
        Source: input.githubToken.hostPath,
        Target: input.githubToken.target,
        ReadOnly: true,
      });
    }
    const fileSources = mounts.map((mount) => mount.Source);
    if (input.workspace !== undefined) {
      mounts.push({
        Type: 'bind',
        Source: input.workspace.hostPath,
        Target: input.workspace.target,
        ReadOnly: false,
      });
    }

    const options: ContainerCreateOptions = {
      Image: input.image,
      // The image supplies the command. The daemon must be PID 1 so docker stop
      // reaches its SIGTERM handler.
      Env: Object.entries(input.env).map(([key, value]) => `${key}=${value}`),
      Labels: {
        [FLEET_MANAGED_LABEL]: FLEET_MANAGED_VALUE,
        [FLEET_ID_LABEL]: input.fleetId,
      },
      HostConfig: { Mounts: mounts },
    };
    try {
      const container = await docker.createContainer(options);
      // Only the read-only files are checked before start. The workspace bind
      // source is a directory the copy has already created.
      mountSources.set(container.id, fileSources);
      return { id: container.id };
    } catch (error) {
      map(error);
    }
  }

  // fallow-ignore-next-line complexity
  async function start(id: string): Promise<void> {
    for (const source of mountSources.get(id) ?? []) {
      const info = await stat(source).catch(() => null);
      if (info === null || !info.isFile()) {
        throw new FleetCauseError(
          'state-unreadable',
          'A credential file is not a regular file; refusing to start the ephemeral machine.'
        );
      }
    }
    try {
      await docker.getContainer(id).start();
    } catch (error) {
      if (isStatus(error, 304)) return;
      map(error);
    }
  }

  async function stop(id: string): Promise<void> {
    try {
      await docker.getContainer(id).stop({ t: STOP_GRACE_SECONDS });
    } catch (error) {
      if (isStatus(error, 304)) return;
      map(error);
    }
  }

  async function remove(id: string): Promise<void> {
    try {
      await docker.getContainer(id).remove({ force: true });
    } catch (error) {
      if (isStatus(error, 404)) return;
      map(error);
    }
  }

  async function inspect(id: string): Promise<FleetRuntimeMachine | null> {
    try {
      const info = await docker.getContainer(id).inspect();
      return {
        id: info.Id,
        image: info.Config.Image,
        createdAt: new Date(info.Created).toISOString(),
        status: toStatus(info.State.Status),
        labels: info.Config.Labels ?? {},
        ...mountField(info.Mounts),
      };
    } catch (error) {
      if (isStatus(error, 404)) return null;
      map(error);
    }
  }

  async function execProbe(id: string): Promise<{ stdout: string; stderr: string }> {
    let stream: Duplex;
    try {
      const exec = await docker.getContainer(id).exec({
        Cmd: ['chatroom', 'ephemeral', 'probe'],
        AttachStdout: true,
        AttachStderr: true,
        Tty: false,
      });
      stream = await exec.start({ hijack: true, stdin: false });
    } catch (error) {
      map(error);
    }

    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    const out = new Writable({
      write(chunk, _encoding, callback) {
        stdout.push(Buffer.from(chunk as Buffer));
        callback();
      },
    });
    const err = new Writable({
      write(chunk, _encoding, callback) {
        stderr.push(Buffer.from(chunk as Buffer));
        callback();
      },
    });

    docker.modem.demuxStream(stream, out, err);

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        stream.destroy();
        reject(
          new FleetCauseError(
            'handshake-timeout',
            'The probe in the ephemeral machine did not answer in time.'
          )
        );
      }, PROBE_TIMEOUT_MS);

      stream.once('end', () => {
        clearTimeout(timer);
        resolve({
          stdout: Buffer.concat(stdout).toString('utf8'),
          stderr: Buffer.concat(stderr).toString('utf8'),
        });
      });
      stream.once('error', (error) => {
        clearTimeout(timer);
        reject(mapDockerError(error, endpoint));
      });
    });
  }

  async function imageExists(ref: string): Promise<boolean> {
    try {
      await docker.getImage(ref).inspect();
      return true;
    } catch (error) {
      if (isStatus(error, 404)) return false;
      map(error);
    }
  }

  /**
   * Download one image reference. Drain the progress stream so Docker finishes
   * the download, and bound the whole call. No registry text reaches the user:
   * an authentication challenge can carry a token.
   */
  async function pull(ref: string): Promise<void> {
    // `docker.pull` resolves with a progress stream. Its public type hides the
    // stream methods, so name the real type once at this boundary.
    let stream: Readable;
    try {
      stream = (await docker.pull(ref)) as Readable;
    } catch {
      throw imagePullFailure(ref, 'Docker did not start the download.');
    }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        stream.destroy();
        reject(imagePullFailure(ref, 'The download took longer than six minutes.'));
      }, IMAGE_PULL_TIMEOUT_MS);
      docker.modem.followProgress(stream, (error: Error | null, progress: PullProgressLine[]) => {
        clearTimeout(timer);
        const rejected = progress.some((line) => line.error !== undefined);
        if ((error !== null && error !== undefined) || rejected) {
          reject(imagePullFailure(ref, 'The registry rejected or interrupted the download.'));
          return;
        }
        resolve();
      });
    });
  }

  return {
    listFleetMachines,
    create,
    start,
    stop,
    remove,
    inspect,
    execProbe,
    imageExists,
    pull,
  };
}
