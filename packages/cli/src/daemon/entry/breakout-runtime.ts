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
import { BreakoutRuntimeError } from '../infrastructure/local/breakout/breakout-errors.js';
import {
  createBreakoutGatewayRuntime,
  type BreakoutGatewayRuntime,
} from '../infrastructure/local/breakout/breakout-gateway-runtime.js';
import {
  createBreakoutRuntimeRegistry,
  type BreakoutRuntimeRegistry,
} from '../infrastructure/local/breakout/breakout-runtime-registry.js';
import { createDockerCli, type DockerCli } from '../infrastructure/local/breakout/docker-cli.js';
import type { CliGatewayService as CliGateway } from '../services/cli-gateway-service/index.js';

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
let gatewayRuntime: BreakoutGatewayRuntime | null = null;
let breakoutHandoff: CliGateway['handoff'] | null = null;

/**
 * Installs the daemon's handoff before the first room turn can start. The gateway holds no backend
 * dependency of its own: it calls this exact function, so the durable task record and the
 * task-inbox sync happen before the room's CLI call returns.
 */
export function configureBreakoutGatewayHandoff(handoff: CliGateway['handoff']): void {
  breakoutHandoff = handoff;
}

function breakoutGatewayFor(context: BreakoutRuntimeContext): BreakoutGatewayRuntime {
  gatewayRuntime ??= createBreakoutGatewayRuntime({
    docker: getDaemonDockerCli(),
    // Startup visibility for the one port a room container may dial.
    log: (message) => console.log(`[BreakoutGateway] ${message}`),
    handoff: async (args) => {
      if (!breakoutHandoff) {
        throw new BreakoutRuntimeError(
          'BREAKOUT_GATEWAY_UNAVAILABLE',
          'The daemon handoff gateway is not ready yet; retry after the daemon starts.'
        );
      }
      return breakoutHandoff(args);
    },
    verifySession: (chatroomId, sessionId) =>
      getBreakoutRuntimeRegistry(context).matchesRecordedSession(chatroomId, sessionId),
  });
  return gatewayRuntime;
}

/** Best effort: a failed gateway stop must not skip the rest of daemon shutdown. */
export async function stopBreakoutGatewayRuntime(): Promise<void> {
  const runtime = gatewayRuntime;
  gatewayRuntime = null;
  breakoutHandoff = null;
  if (!runtime) return;
  try {
    await runtime.stop();
  } catch {
    // shutdown continues
  }
}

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
    gateway: { ensureStarted: () => breakoutGatewayFor(context).ensureStarted() },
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
