/**
 * The daemon's view of one breakout room at spawn time: which container runs it, what it may
 * authenticate as, and how to reach its in-container OpenCode server.
 *
 * `BreakoutExecTargetResolver.resolve` is the seam every container harness consults: it returns
 * null for every host directory, so the host spawn path stays byte-for-byte unchanged.
 */

import { isAbsolute, relative, resolve, sep } from 'node:path';

import type { BreakoutCredentials } from '../../../../infrastructure/breakout/breakout-credential-store.js';

export interface BreakoutExecTarget {
  chatroomId: string;
  containerName: string;
  /** Absolute host path bind-mounted at /workspace. */
  hostWorkspaceDir: string;
  /** Makes the container exist and run before every turn. */
  ensureRunning(): Promise<void>;
  /** What the room may authenticate as. The launcher picks one entry by harness. */
  credentials: BreakoutCredentials;
  breakoutSessionId: string;
  containerConvexUrl: string | null;
  /** Container-reachable daemon gateway (`http://host.docker.internal:<port>`). */
  gatewayUrl: string;
  /** Host port published for the container's OpenCode server; memoised per target. */
  opencodeHostPort(): Promise<number>;
}

/** The only surface a harness service needs from the breakout runtime registry. */
export interface BreakoutExecTargetResolver {
  resolve(chatroomId: string, workingDir: string): Promise<BreakoutExecTarget | null>;
}

/**
 * Process-wide resolver, installed by `configureBreakoutTargets` in the harness registry. Machine
 * registration initialises the harness registry before the daemon session exists, so the resolver
 * cannot be passed at construction; this slot is read on every spawn.
 */
let installedBreakoutExecTargets: BreakoutExecTargetResolver | undefined;

export function installBreakoutExecTargets(resolver: BreakoutExecTargetResolver | null): void {
  installedBreakoutExecTargets = resolver ?? undefined;
}

export function getInstalledBreakoutExecTargets(): BreakoutExecTargetResolver | undefined {
  return installedBreakoutExecTargets;
}

/** Maps a host cwd under the room workspace to its /workspace path. Anything outside is refused. */
export function mapHostCwdToContainer(hostWorkspaceDir: string, cwd: string): string {
  const workspace = resolve(hostWorkspaceDir);
  const relativePath = relative(workspace, resolve(cwd));
  if (relativePath.startsWith('..') || isAbsolute(relativePath)) {
    throw new Error(
      `Breakout working directory ${cwd} is outside the room workspace ${hostWorkspaceDir}`
    );
  }
  return relativePath === '' ? '/workspace' : `/workspace/${relativePath.split(sep).join('/')}`;
}
