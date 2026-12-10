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

import {
  acquireFleetSingleton,
  markPreviousRunOrphans,
  stopAllAndMarkStopped,
} from '../../daemon/ephemeral/application/daemon-lifecycle.js';
import { createConvexRegistrationProbe } from '../../daemon/ephemeral/application/wait-for-registration.js';
import { createConvexMachineCredentialClient } from '../../daemon/ephemeral/auth/machine-credential-client.js';
import type { DaemonDeps } from '../../daemon/ephemeral/deps.js';
import { pidPath } from '../../daemon/ephemeral/paths.js';
import { createDockerodeRuntime } from '../../daemon/ephemeral/runtime/dockerode-runtime.js';
import { startChannelServer } from '../../daemon/ephemeral/server/channel-server.js';
import { createConvexMachineSyncClient } from '../../daemon/ephemeral/sync/sync-client.js';
import { daemonSyncPort } from '../../daemon/ephemeral/sync/sync-port.js';
import { createFleetSync } from '../../daemon/ephemeral/sync/sync-service.js';
import { getSessionId } from '../../infrastructure/auth/storage.js';
import { getConvexClient, getConvexUrl } from '../../infrastructure/convex/client.js';

export async function fleetDaemonRun(): Promise<void> {
  const singleton = await acquireFleetSingleton();
  if (!singleton.acquired) {
    console.error(`Fleet daemon already running (PID: ${singleton.pid})`);
    return;
  }

  const warn = (message: string): void => {
    console.error(`⚠️  ${message}`);
  };

  const convexUrl = getConvexUrl();
  const deps: DaemonDeps = {
    runtime: createDockerodeRuntime(),
    credentialClient: createConvexMachineCredentialClient({
      getSessionId,
      getClient: getConvexClient,
      getConvexUrl,
    }),
    registrationProbe: createConvexRegistrationProbe({ getSessionId, getClient: getConvexClient }),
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

  // Reconcile before the channel accepts connections, so a create that
  // follows `daemon start` cannot race the orphan marking.
  await markPreviousRunOrphans(deps);

  const server = await startChannelServer(deps);
  // Start the timers only after the socket listens: a failed bind must not
  // leave an interval that keeps a half-started daemon alive.
  sync.start();
  deps.requestShutdown = () => {
    void server.close();
  };

  const cleanup = async (): Promise<void> => {
    try {
      await stopAllAndMarkStopped(deps);
    } catch (error) {
      console.error(
        `⚠️  Shutdown could not stop every ephemeral machine: ${(error as Error).message}`
      );
    }
    await sync.stop();
    await server.close();
    await rm(pidPath(), { force: true });
  };

  process.on('SIGINT', () => {
    void cleanup().then(() => process.exit(0));
  });
  process.on('SIGTERM', () => {
    void cleanup().then(() => process.exit(0));
  });

  await server.closed;
  // A `daemon stop` request reaches here: flush the stopped state before exit.
  await sync.stop();
  await rm(pidPath(), { force: true });
}
