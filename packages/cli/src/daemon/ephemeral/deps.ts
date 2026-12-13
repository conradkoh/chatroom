/**
 * Fleet dependency shape.
 *
 * Use cases receive their collaborators through this object. The container
 * runtime is a port; tests pass `fake-container-runtime.ts`. `homeDir` is an
 * alternate root, not a mock.
 */

import type { RegistrationProbe } from './application/wait-for-registration.js';
import type { MachineCredentialClient } from './auth/machine-credential-client.js';
import type { GitHubTokenReader } from './credentials/github-token.js';
import type { ContainerRuntime } from './runtime/runtime-port.js';
import type { MachineSyncPort } from './sync/sync-port.js';

export interface BaseDeps {
  runtime: ContainerRuntime;
  homeDir?: string;
  /** The host's backend URL. Defaults to the CLI Convex URL. */
  convexUrl?: string;
  /** The fleet id of this scope. Set by the fleet daemon and the stop fallback. */
  fleetId?: string;
  /** Diagnostic sink. Diagnostics never go to stdout. */
  warn?: (message: string) => void;
  /** Queue backend deletes. Absent means "do not queue" (unit tests). */
  sync?: MachineSyncPort;
  /** Read the host GitHub token. Defaults to a bounded `gh auth token`. */
  githubTokenReader?: GitHubTokenReader;
}

export interface DaemonDeps extends BaseDeps {
  /** Host-session credential mint and rollback revoke for create. */
  credentialClient?: MachineCredentialClient;
  /** Host-session observation of the in-machine registration. */
  registrationProbe?: RegistrationProbe;
  /** Ask the channel server to stop accepting connections after a shutdown reply. */
  requestShutdown?: () => void;
}

/** The dependencies that create needs. The fleet daemon always provides them. */
export type CreateDeps = DaemonDeps & {
  credentialClient: MachineCredentialClient;
  registrationProbe: RegistrationProbe;
};
