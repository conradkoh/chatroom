/**
 * `chatroom ephemeral daemon run` — the foreground daemon process body.
 *
 * This process opens the `AF_UNIX` channel, answers requests, and owns the
 * ephemeral machines. It queues backend deletes through a persistent outbox
 * with the stored CLI session, and never registers a machine daemon. The
 * in-machine daemon owns each machine row. It never opens a network listener.
 * `daemon start` spawns it detached.
 */

import { rm } from 'node:fs/promises';
import { hostname } from 'node:os';

import {
  acquireFleetSingleton,
  markPreviousRunOrphans,
  stopAllAndMarkStopped,
} from '../../daemon/ephemeral/application/daemon-lifecycle.js';
import { retireLegacyFleet } from '../../daemon/ephemeral/application/retire-legacy-fleet.js';
import { createConvexRegistrationProbe } from '../../daemon/ephemeral/application/wait-for-registration.js';
import { createConvexMachineCredentialClient } from '../../daemon/ephemeral/auth/machine-credential-client.js';
import type { CreateDeps, DaemonDeps } from '../../daemon/ephemeral/deps.js';
import { fleetImageRef } from '../../daemon/ephemeral/image.js';
import { pidPath } from '../../daemon/ephemeral/paths.js';
import { createConvexDeleteRequestClient } from '../../daemon/ephemeral/requests/delete-request-client.js';
import { executeDeleteRequest } from '../../daemon/ephemeral/requests/execute-delete-request.js';
import { executeStartRequest } from '../../daemon/ephemeral/requests/execute-start-request.js';
import { createHostRequestPoller } from '../../daemon/ephemeral/requests/host-request-poller.js';
import { createConvexStartRequestClient } from '../../daemon/ephemeral/requests/start-request-client.js';
import { createDockerodeRuntime } from '../../daemon/ephemeral/runtime/dockerode-runtime.js';
import { startChannelServer } from '../../daemon/ephemeral/server/channel-server.js';
import { ensureFleetId } from '../../daemon/ephemeral/state/state-store.js';
import { createConvexMachineSyncClient } from '../../daemon/ephemeral/sync/sync-client.js';
import { daemonSyncPort } from '../../daemon/ephemeral/sync/sync-port.js';
import { createFleetSync } from '../../daemon/ephemeral/sync/sync-service.js';
import { getSessionId } from '../../infrastructure/auth/storage.js';
import { getConvexClient, getConvexUrl } from '../../infrastructure/convex/client.js';
import { loadMachineConfig } from '../../infrastructure/machine/index.js';
import { getVersion } from '../../version.js';

// fallow-ignore-next-line complexity
export async function fleetDaemonRun(): Promise<void> {
  // Resolve the scope before the lock, so the lock and every later path agree.
  const convexUrl = getConvexUrl();

  const singleton = await acquireFleetSingleton(undefined, convexUrl);
  if (!singleton.acquired) {
    console.error(`Fleet daemon already running (PID: ${singleton.pid})`);
    return;
  }

  const warn = (message: string): void => {
    console.error(`⚠️  ${message}`);
  };

  const credentialClient = createConvexMachineCredentialClient({
    getSessionId,
    getClient: getConvexClient,
    getConvexUrl,
  });
  const registrationProbe = createConvexRegistrationProbe({
    getSessionId,
    getClient: getConvexClient,
  });
  const deps: DaemonDeps = {
    runtime: createDockerodeRuntime(),
    credentialClient,
    registrationProbe,
    convexUrl,
    warn,
  };

  const sync = createFleetSync({
    client: createConvexMachineSyncClient({ getSessionId, getClient: getConvexClient }),
    convexUrl,
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    warn,
  });
  deps.sync = daemonSyncPort(sync, convexUrl);

  // The first scoped start retires the old global root. The legacy daemon
  // could still claim requests on another backend, so it must not survive.
  await retireLegacyFleet({
    runtime: deps.runtime,
    ...(deps.homeDir === undefined ? {} : { homeDir: deps.homeDir }),
    warn,
  });

  // Resolve the fleet id before the channel accepts connections. Every request
  // and every Docker filter reads it, so it must never be absent on a request.
  const fleetId = await ensureFleetId(deps.homeDir, deps.convexUrl);
  // Docker operations are filtered by this value, so this daemon can never
  // stop a container that belongs to another backend's fleet.
  deps.fleetId = fleetId;

  // Reconcile before the channel accepts connections, so a create that
  // follows `daemon start` cannot race the orphan marking.
  await markPreviousRunOrphans(deps);

  const server = await startChannelServer(deps);

  const startRequestClient = createConvexStartRequestClient({
    getSessionId,
    getClient: getConvexClient,
  });
  const createDeps: CreateDeps = { ...deps, credentialClient, registrationProbe };
  const machineConfig = await loadMachineConfig().catch(() => null);
  const deleteRequestClient = createConvexDeleteRequestClient({
    getSessionId,
    getClient: getConvexClient,
    hostId: fleetId,
  });
  const poller = createHostRequestPoller({
    client: startRequestClient,
    hostId: fleetId,
    hostName: hostname(),
    // A host with no registered machine advertises nothing, so eligibility
    // cannot bind a workspace to it.
    servedMachineId: machineConfig?.machineId ?? null,
    deletes: {
      client: deleteRequestClient,
      execute: (claimed) =>
        executeDeleteRequest({ claimed, deps: createDeps, client: deleteRequestClient, warn }),
    },
    execute: (request) =>
      executeStartRequest({
        requestId: request.requestId,
        deps: createDeps,
        client: startRequestClient,
        image: fleetImageRef(getVersion()),
        ...(request.setup === undefined ? {} : { setup: request.setup }),
        warn,
      }),
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    warn,
  });

  // Start the timers only after the socket listens: a failed bind must not
  // leave an interval that keeps a half-started daemon alive.
  sync.start();
  poller.start();
  deps.requestShutdown = () => {
    void poller.stop().then(() => server.close());
  };

  const cleanup = async (): Promise<void> => {
    await poller.stop();
    try {
      await stopAllAndMarkStopped(deps);
    } catch (error) {
      console.error(
        `⚠️  Shutdown could not stop every ephemeral machine: ${(error as Error).message}`
      );
    }
    await sync.stop();
    await server.close();
    await rm(pidPath(deps.homeDir, deps.convexUrl), { force: true });
  };

  process.on('SIGINT', () => {
    void cleanup().then(() => process.exit(0));
  });
  process.on('SIGTERM', () => {
    void cleanup().then(() => process.exit(0));
  });

  await server.closed;
  await poller.stop();
  // A `daemon stop` request reaches here: flush the stopped state before exit.
  await sync.stop();
  await rm(pidPath(deps.homeDir, deps.convexUrl), { force: true });
}
