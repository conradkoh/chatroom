/**
 * The real container runtime adapter.
 *
 * Every Docker call goes through here. Transport and API failures are mapped
 * to named causes with `mapDockerError`; nothing above this file sees a
 * dockerode error.
 *
 * The credential mount is a single read-only bind. No port is published and no
 * network mode is set. `start` refuses to run when the host credential source
 * is not a regular file, because Docker would otherwise create a directory at
 * the missing source and the mount could never carry the credential.
 */

import { stat } from 'node:fs/promises';
import { Writable } from 'node:stream';
import type { Duplex } from 'node:stream';

import Docker from 'dockerode';
import type { ContainerCreateOptions } from 'dockerode';

import { CREDENTIAL_MOUNT_PATH } from '../paths.js';
import { resolveDockerEndpoint } from './endpoint.js';
import type { DockerEndpoint } from './endpoint.js';
import { FleetCauseError, mapDockerError } from './errors.js';
import { FLEET_ID_LABEL, FLEET_MANAGED_LABEL, FLEET_MANAGED_VALUE } from './runtime-port.js';
import type {
  ContainerRuntime,
  CreateContainerInput,
  FleetRuntimeMachine,
  RuntimeStatus,
} from './runtime-port.js';

const PROBE_TIMEOUT_MS = 15_000;
const STOP_GRACE_SECONDS = 5;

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
function connectionOptions(endpoint: DockerEndpoint): Docker.DockerOptions {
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

function mountField(mounts: readonly { Destination?: string; Source?: string }[] | undefined): {
  credentialHostPath?: string;
} {
  const source = mounts?.find((mount) => mount.Destination === CREDENTIAL_MOUNT_PATH)?.Source;
  return source === undefined ? {} : { credentialHostPath: source };
}

export function createDockerodeRuntime(
  endpoint: DockerEndpoint = resolveDockerEndpoint()
): ContainerRuntime {
  const docker = new Docker(connectionOptions(endpoint));
  const mountSources = new Map<string, string>();

  function map(error: unknown): never {
    if (error instanceof FleetCauseError) throw error;
    throw mapDockerError(error, endpoint);
  }

  async function listFleetMachines(): Promise<FleetRuntimeMachine[]> {
    try {
      const list = await docker.listContainers({
        all: true,
        filters: {
          label: [`${FLEET_MANAGED_LABEL}=${FLEET_MANAGED_VALUE}`, FLEET_ID_LABEL],
        },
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
    const options: ContainerCreateOptions = {
      Image: input.image,
      Cmd: ['sleep', 'infinity'],
      Labels: {
        [FLEET_MANAGED_LABEL]: FLEET_MANAGED_VALUE,
        [FLEET_ID_LABEL]: input.fleetId,
      },
      HostConfig: {
        Mounts: [
          {
            Type: 'bind',
            Source: input.credential.hostPath,
            Target: input.credential.target,
            ReadOnly: true,
          },
        ],
      },
    };
    try {
      const container = await docker.createContainer(options);
      mountSources.set(container.id, input.credential.hostPath);
      return { id: container.id };
    } catch (error) {
      map(error);
    }
  }

  // fallow-ignore-next-line complexity
  async function start(id: string): Promise<void> {
    const source = mountSources.get(id);
    if (source !== undefined) {
      const info = await stat(source).catch(() => null);
      if (info === null || !info.isFile()) {
        throw new FleetCauseError(
          'state-unreadable',
          'The credential file is not a regular file; refusing to start the ephemeral machine.'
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

  return {
    listFleetMachines,
    create,
    start,
    stop,
    remove,
    inspect,
    execProbe,
    imageExists,
  };
}
