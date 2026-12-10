/**
 * `chatroom ephemeral daemon run` — the foreground daemon process body.
 *
 * This process opens the `AF_UNIX` channel, answers requests, and owns the
 * ephemeral machines. It never contacts Convex, never reads a session and never
 * opens a network listener. `daemon start` spawns it detached.
 */

import { rm } from 'node:fs/promises';

import {
  acquireFleetSingleton,
  markPreviousRunOrphans,
  stopAllAndMarkStopped,
} from '../../daemon/ephemeral/application/daemon-lifecycle.js';
import type { DaemonDeps } from '../../daemon/ephemeral/deps.js';
import { pidPath } from '../../daemon/ephemeral/paths.js';
import { createDockerodeRuntime } from '../../daemon/ephemeral/runtime/dockerode-runtime.js';
import { startChannelServer } from '../../daemon/ephemeral/server/channel-server.js';

export async function fleetDaemonRun(): Promise<void> {
  const singleton = await acquireFleetSingleton();
  if (!singleton.acquired) {
    console.error(`Fleet daemon already running (PID: ${singleton.pid})`);
    return;
  }

  const deps: DaemonDeps = {
    runtime: createDockerodeRuntime(),
    warn: (message) => console.error(`⚠️  ${message}`),
  };

  // Reconcile before the channel accepts connections, so a create that
  // follows `daemon start` cannot race the orphan marking.
  await markPreviousRunOrphans(deps);

  const server = await startChannelServer(deps);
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
  await rm(pidPath(), { force: true });
}
