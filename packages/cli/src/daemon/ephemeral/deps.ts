/**
 * Workspace-host dependency shape.
 *
 * The host worker needs only local paths, the backend URL, an optional warning
 * sink and the host GitHub token reader. No container runtime, image or
 * machine credential is part of the host-only flow.
 */

import type { GitHubTokenReader } from './credentials/github-token.js';

export interface HostDeps {
  homeDir?: string;
  /** The host's backend URL. Defaults to the CLI Convex URL. */
  convexUrl?: string;
  /** Diagnostic sink. Diagnostics never go to stdout. */
  warn?: (message: string) => void;
  /** Read the host GitHub token. Defaults to a bounded `gh auth token`. */
  githubTokenReader?: GitHubTokenReader;
  /** Override the git availability probe. Defaults to probing `git --version`. */
  gitAvailable?: boolean;
}
