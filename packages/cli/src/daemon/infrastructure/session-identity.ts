/**
 * Session identity port — the daemon session fields the outbound adapters and the workspace
 * service act for. `entry/` provides the daemon session, which satisfies this shape.
 */

import type { BackendOps } from '../../infrastructure/deps/index.js';

/** Daemon session identity and backend the adapters read. */
export interface DaemonSessionIdentity {
  sessionId: string;
  machineId: string;
  backend: BackendOps;
}
