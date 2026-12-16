/**
 * `chatroom ephemeral daemon run` — the foreground host worker process body.
 *
 * This process polls backend start requests and deletes over its stored CLI
 * session, copies workspaces on the host and removes copied folders. It opens
 * no network listener and never runs a container. `daemon start` spawns it
 * detached.
 */

import { hostname } from 'node:os';

import {
  acquireFleetSingleton,
  cleanupFleetFiles,
} from '../../daemon/ephemeral/application/daemon-lifecycle.js';
import { cleanupLegacyEphemeralCredentials } from '../../daemon/ephemeral/application/legacy-credentials-cleanup.js';
import type { HostDeps } from '../../daemon/ephemeral/deps.js';
import { createConvexDeleteRequestClient } from '../../daemon/ephemeral/requests/delete-request-client.js';
import { executeDeleteRequest } from '../../daemon/ephemeral/requests/execute-delete-request.js';
import { executeStartRequest } from '../../daemon/ephemeral/requests/execute-start-request.js';
import { createHostRequestPoller } from '../../daemon/ephemeral/requests/host-request-poller.js';
import { createConvexStartRequestClient } from '../../daemon/ephemeral/requests/start-request-client.js';
import { ensureHostId } from '../../daemon/ephemeral/state/state-store.js';
import { getSessionId } from '../../infrastructure/auth/storage.js';
import { getConvexClient, getConvexUrl } from '../../infrastructure/convex/client.js';
import { loadMachineConfig } from '../../infrastructure/machine/index.js';

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Run the workspace host daemon body until SIGINT or SIGTERM. */
// fallow-ignore-next-line complexity
export async function fleetDaemonRun(): Promise<void> {
  const convexUrl = getConvexUrl();

  const singleton = await acquireFleetSingleton(undefined, convexUrl);
  if (!singleton.acquired) {
    console.error(`Workspace host daemon already running (PID: ${singleton.pid})`);
    return;
  }

  const warn = (message: string): void => {
    console.error(`⚠️  ${message}`);
  };

  const deps: HostDeps = {
    convexUrl,
    warn,
  };

  try {
    await cleanupLegacyEphemeralCredentials({ warn });
  } catch (error) {
    warn(`Legacy credential cleanup failed: ${errorMessageOf(error)}`);
  }

  try {
    const hostId = await ensureHostId(deps.homeDir, deps.convexUrl);

    const startRequestClient = createConvexStartRequestClient({
      getSessionId,
      getClient: getConvexClient,
    });
    const deleteRequestClient = createConvexDeleteRequestClient({
      getSessionId,
      getClient: getConvexClient,
      hostId,
    });
    const machineConfig = await loadMachineConfig().catch(() => null);
    const poller = createHostRequestPoller({
      client: startRequestClient,
      hostId,
      hostName: hostname(),
      // A host with no registered machine advertises nothing, so eligibility
      // cannot bind a workspace to it.
      servedMachineId: machineConfig?.machineId ?? null,
      deletes: {
        client: deleteRequestClient,
        execute: (claimed) =>
          executeDeleteRequest({ claimed, deps, client: deleteRequestClient, warn }),
      },
      execute: (request) =>
        executeStartRequest({
          requestId: request.requestId,
          deps,
          client: startRequestClient,
          ...(request.setup === undefined ? {} : { setup: request.setup }),
          warn,
        }),
      now: () => Date.now(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      warn,
    });

    poller.start();

    let stopping = false;
    const shutdown = async (): Promise<void> => {
      if (stopping) return;
      stopping = true;
      await poller.stop();
      await cleanupFleetFiles(deps.homeDir, deps.convexUrl);
    };
    const exitOnSignal = (): void => {
      void shutdown().then(
        () => process.exit(0),
        (error: unknown) => {
          console.error(`⚠️  Shutdown failed: ${errorMessageOf(error)}`);
          process.exit(1);
        }
      );
    };
    process.once('SIGINT', exitOnSignal);
    process.once('SIGTERM', exitOnSignal);

    // Stay alive until a signal arrives; the poller loop holds the timers.
    await new Promise<void>(() => undefined);
  } catch (error) {
    await cleanupFleetFiles(deps.homeDir, deps.convexUrl);
    throw error;
  }
}
