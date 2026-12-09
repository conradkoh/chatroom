/**
 * Guidelines Deps — dependency interfaces for the guidelines commands.
 *
 * Uses BackendOps for fetching and displaying guidelines. The commands are
 * public, so no session dependency is required.
 */

import type { BackendOps } from '../../infrastructure/deps/index.js';

/**
 * All external dependencies for the guidelines commands.
 */
export interface GuidelinesDeps {
  backend: BackendOps;
}
