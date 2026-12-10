/**
 * Fleet dependency shape.
 *
 * Use cases receive their collaborators through this object. The container
 * runtime is a port; tests pass `fake-container-runtime.ts`. `homeDir` is an
 * alternate root, not a mock.
 */

import type { ContainerRuntime } from './runtime/runtime-port.js';
import type { MachineSyncPort } from './sync/sync-port.js';

export interface BaseDeps {
  runtime: ContainerRuntime;
  homeDir?: string;
  /** Diagnostic sink. Diagnostics never go to stdout. */
  warn?: (message: string) => void;
  /** Mirror state into the backend. Absent means "do not sync" (unit tests). */
  sync?: MachineSyncPort;
}

export interface DaemonDeps extends BaseDeps {
  /** Ask the channel server to stop accepting connections after a shutdown reply. */
  requestShutdown?: () => void;
}
