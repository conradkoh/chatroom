/**
 * Docker availability for the machine capability report.
 *
 * The palette gates the ephemeral-chatroom command on Docker, and only the
 * machine's host can answer. The probe is one bounded `version` call through
 * the same endpoint resolver the fleet uses.
 *
 * Three outcomes, on purpose:
 * - `true`  — Docker answered.
 * - `false` — Docker is absent or refused the call.
 * - `undefined` — the endpoint could not be resolved, so availability is
 *   unknown. Unknown must never be reported as unavailable.
 */

import Docker from 'dockerode';

import { dockerConnectionOptions } from '../ephemeral/runtime/dockerode-runtime.js';
import { resolveDockerEndpoint } from '../ephemeral/runtime/endpoint.js';

/** The probe answers within this bound or counts as unavailable. */
const PROBE_TIMEOUT_MS = 3_000;

export interface DockerAvailabilityProbe {
  check(): Promise<boolean | undefined>;
}

/** Resolve with `promise`, or reject when the timeout expires. */
function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('The Docker probe timed out'));
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

export interface DockerAvailabilityProbeOptions {
  /** Injectable check for tests. Defaults to one dockerode `version` call. */
  check?: () => Promise<unknown>;
}

/** Create the capability report's Docker probe. */
export function createDockerAvailabilityProbe(
  options: DockerAvailabilityProbeOptions = {}
): DockerAvailabilityProbe {
  async function defaultCheck(): Promise<unknown> {
    const docker = new Docker(dockerConnectionOptions(resolveDockerEndpoint()));
    return await docker.version();
  }

  return {
    // fallow-ignore-next-line complexity
    async check() {
      if (options.check === undefined) {
        try {
          resolveDockerEndpoint();
        } catch {
          return undefined;
        }
      }
      try {
        await withTimeout((options.check ?? defaultCheck)(), PROBE_TIMEOUT_MS);
        return true;
      } catch {
        return false;
      }
    },
  };
}
