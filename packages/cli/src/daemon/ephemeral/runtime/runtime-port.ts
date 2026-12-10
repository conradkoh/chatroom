/**
 * The substitutable boundary over the container runtime.
 *
 * `dockerode-runtime.ts` is the only real adapter. Tests use
 * `fake-container-runtime.ts`, which implements this interface. Use cases call
 * the port, never Docker directly.
 */

/** Fleet label pair. Every query requires both keys. */
export const FLEET_MANAGED_LABEL = 'dev.chatroom.fleet.managed';
export const FLEET_ID_LABEL = 'dev.chatroom.fleet.id';
export const FLEET_MANAGED_VALUE = 'true';

export type RuntimeStatus = 'running' | 'exited' | 'missing';

export interface FleetRuntimeContainer {
  id: string;
  image: string;
  createdAt: string;
  status: RuntimeStatus;
  labels: Record<string, string>;
  /** Host source path of the credential mount, when the container carries one. */
  credentialHostPath?: string;
}

export interface CreateContainerInput {
  image: string;
  fleetId: string;
  credential: { hostPath: string; target: string };
}

export interface ContainerRuntime {
  /** List every container that carries both fleet labels. */
  listFleetContainers(): Promise<FleetRuntimeContainer[]>;
  /** Create one stopped container with the fleet labels and the read-only mount. */
  create(input: CreateContainerInput): Promise<{ id: string }>;
  /** Start one container. The credential file must be a regular file first. */
  start(id: string): Promise<void>;
  /** Stop one container with a short grace period. */
  stop(id: string): Promise<void>;
  /** Remove one container, force when running. A missing container is not an error. */
  remove(id: string): Promise<void>;
  /** Inspect one container. Returns null on 404. */
  inspect(id: string): Promise<FleetRuntimeContainer | null>;
  /** Run the in-container probe and return its captured streams. */
  execProbe(id: string): Promise<{ stdout: string; stderr: string }>;
  /** True when the image reference exists locally. */
  imageExists(ref: string): Promise<boolean>;
}

/** True only when the container carries both fleet labels. */
export function isFleetContainer(container: FleetRuntimeContainer): boolean {
  return (
    container.labels[FLEET_MANAGED_LABEL] === FLEET_MANAGED_VALUE &&
    typeof container.labels[FLEET_ID_LABEL] === 'string' &&
    container.labels[FLEET_ID_LABEL].length > 0
  );
}
