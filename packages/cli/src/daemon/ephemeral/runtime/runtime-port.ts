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

export interface FleetRuntimeMachine {
  id: string;
  image: string;
  createdAt: string;
  status: RuntimeStatus;
  labels: Record<string, string>;
  /** Host source path of the probe credential mount, when the container carries one. */
  credentialHostPath?: string;
  /** Host source path of the machine credential mount, when the container carries one. */
  authCredentialHostPath?: string;
  /** Host source path of the GitHub token mount, when the container carries one. */
  githubTokenHostPath?: string;
}

/** One read-write host directory. The machine sees nothing else of the host filesystem. */
export interface DirectoryMount {
  hostPath: string;
  target: string;
  readOnly?: false;
}

export interface CreateContainerInput {
  image: string;
  fleetId: string;
  /** The probe credential file. */
  credential: { hostPath: string; target: string };
  /** The backend machine credential file. */
  authCredential: { hostPath: string; target: string };
  /** The host GitHub token file. Absent when the host has no token. */
  githubToken?: { hostPath: string; target: string };
  /** The copied workspace, mounted read-write. Absent for a slice 2/3 machine. */
  workspace?: DirectoryMount;
  /** Non-secret environment values. No credential value may appear here. */
  env: Record<string, string>;
}

export interface ContainerRuntime {
  /**
   * List every container that carries both fleet labels, filtered to one fleet
   * id when a value is given. An omitted id lists every fleet machine.
   */
  listFleetMachines(fleetId?: string): Promise<FleetRuntimeMachine[]>;
  /** Create one stopped container with the fleet labels and the read-only mount. */
  create(input: CreateContainerInput): Promise<{ id: string }>;
  /** Start one container. The credential file must be a regular file first. */
  start(id: string): Promise<void>;
  /** Stop one container with a short grace period. */
  stop(id: string): Promise<void>;
  /** Remove one container, force when running. A missing container is not an error. */
  remove(id: string): Promise<void>;
  /** Inspect one container. Returns null on 404. */
  inspect(id: string): Promise<FleetRuntimeMachine | null>;
  /** Run the in-container probe and return its captured streams. */
  execProbe(id: string): Promise<{ stdout: string; stderr: string }>;
  /** True when the image reference exists locally. */
  imageExists(ref: string): Promise<boolean>;
  /**
   * Download one image reference. The call is bounded by the adapter timeout.
   * Reject with `image-pull-failed` on a registry, authentication, platform or
   * timeout failure.
   */
  pull(ref: string): Promise<void>;
}

/** True only when the container carries both fleet labels. */
function isFleetMachine(machine: FleetRuntimeMachine): boolean {
  return (
    machine.labels[FLEET_MANAGED_LABEL] === FLEET_MANAGED_VALUE &&
    typeof machine.labels[FLEET_ID_LABEL] === 'string' &&
    machine.labels[FLEET_ID_LABEL].length > 0
  );
}

/**
 * True only when the container carries both fleet labels and its fleet id
 * equals this scope's id. A container from another scope must never be
 * inspected further, removed, or queued for a backend delete.
 */
export function isFleetMachineInScope(machine: FleetRuntimeMachine, fleetId: string): boolean {
  return isFleetMachine(machine) && machine.labels[FLEET_ID_LABEL] === fleetId;
}
