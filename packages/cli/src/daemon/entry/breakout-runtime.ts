/**
 * Lazy process-wide holders for the breakout runtime.
 *
 * The Docker port caches the resolved binary path, and the runtime registry mints one room session
 * per room generation. Both must be shared by every caller in the daemon, so each is created once,
 * on first use, after the daemon session exists.
 */

import { asConvexSessionId, type SessionId } from './daemon-types.js';
import { api, type Id } from '../../api.js';
import type { BackendOps } from '../../infrastructure/deps/index.js';
import { getVersion } from '../../version.js';
import {
  reconcileBreakoutContainers,
  type ReconcileBreakoutContainersOptions,
} from '../infrastructure/local/breakout/breakout-container-runtime.js';
import {
  createBreakoutRuntimeRegistry,
  type BreakoutRuntimeRegistry,
} from '../infrastructure/local/breakout/breakout-runtime-registry.js';
import { createDockerCli, type DockerCli } from '../infrastructure/local/breakout/docker-cli.js';

let dockerCli: DockerCli | null = null;

export function getDaemonDockerCli(): DockerCli {
  dockerCli ??= createDockerCli();
  return dockerCli;
}

/** The daemon identity the breakout runtime is bound to for this process. */
export interface BreakoutRuntimeContext {
  machineId: string;
  sessionId: SessionId;
  convexUrl: string;
  backend: Pick<BackendOps, 'query' | 'mutation'>;
}

let registry: BreakoutRuntimeRegistry | null = null;

export function getBreakoutRuntimeRegistry(
  context: BreakoutRuntimeContext
): BreakoutRuntimeRegistry {
  registry ??= createBreakoutRuntimeRegistry({
    machineId: context.machineId,
    sessionId: context.sessionId,
    convexUrl: context.convexUrl,
    backend: context.backend,
    docker: getDaemonDockerCli(),
    cliVersion: getVersion(),
  });
  return registry;
}

/**
 * Reconciles this machine's managed containers against the backend. Never throws: it runs after a
 * capability push and at startup, and must not fail either of them.
 */
export async function reconcileManagedBreakoutContainers(
  context: BreakoutRuntimeContext,
  options: ReconcileBreakoutContainersOptions
): Promise<void> {
  await reconcileBreakoutContainers(
    {
      docker: getDaemonDockerCli(),
      listRoomStates: async (chatroomIds) =>
        (await context.backend.query(api.breakoutRooms.listBreakoutRoomStates, {
          sessionId: asConvexSessionId(context.sessionId),
          machineId: context.machineId,
          chatroomIds: chatroomIds as Id<'chatroom_rooms'>[],
        })) as { chatroomId: string; lifecycle: string; generation: number }[],
    },
    options
  );
}
