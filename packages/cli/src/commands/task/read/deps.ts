/**
 * Task Read Deps — dependency interfaces for the task read command.
 *
 * Applies interface segregation: the command declares exactly which
 * dependencies it needs, so tests only mock what's relevant.
 */

import type { TaskReadGatewayOps } from '../../../infrastructure/cli-gateway/contract.js';
import type { BackendOps, SessionOps } from '../../../infrastructure/deps/index.js';

/**
 * All external dependencies for the task read command.
 *
 * - `backend`: Convex client for the placement check and the custom-role path
 * - `session`: Authentication and session retrieval
 * - `gateway`: Daemon CLI gateway for a role with a machine placement
 */
export interface TaskReadDeps {
  backend: BackendOps;
  session: SessionOps;
  gateway: TaskReadGatewayOps;
}
