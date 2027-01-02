/**
 * Hidden `chatroom machine daemon supervise` command.
 *
 * Wires the real process, file and clock ports into the supervisor core. The
 * supervisor is started detached by `daemon start --background`, `restart` and
 * `update`; it owns the worker life cycle until a requested stop or the
 * restart limit.
 */

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

import {
  DAEMON_MAX_CONSECUTIVE_RESTARTS,
  DAEMON_READY_TIMEOUT_MS,
  DAEMON_STABLE_RUN_MS,
  DAEMON_SUPERVISION_BASE_DELAY_MS,
  DAEMON_SUPERVISION_MAX_DELAY_MS,
  daemonHttpPort,
  healthUrlFor,
  isHttpDaemonUrl,
  isLocalDaemonHost,
} from '@workspace/shared/domain/daemon-lifecycle';

import { waitForWorkerHealth } from './daemon-health.js';
import { createMainSupervisor } from '../../daemon/domain/usecase/main-supervisor.js';
import type { SupervisorWorkerExit } from '../../daemon/domain/usecase/main-supervisor.js';
import { resolveLocalWebPort } from '../../daemon/entry/resolve-local-web-port.js';
import { processStartMarker } from '../../daemon/ephemeral/application/daemon-lifecycle.js';
import { getConvexUrl } from '../../infrastructure/convex/client.js';
import { buildChatroomSpawnEnv } from '../../infrastructure/convex/spawn-env.js';
import {
  hasStopRequest,
  removeStaleStopRequests,
  removeStopRequest,
  writeSupervisorState,
} from '../../infrastructure/machine/daemon-supervisor-state.js';

export type DaemonSuperviseOptions = {
  ownerUserId?: string | undefined;
  daemonUrl?: string | undefined;
};

const WORKER_READY_PROBE_TIMEOUT_MS = 1_000;

// fallow-ignore-next-line complexity
export async function daemonSupervise(
  options: DaemonSuperviseOptions
): Promise<{ exitCode: 0 | 1 }> {
  const daemonUrl = options.daemonUrl ?? `http://127.0.0.1:${resolveLocalWebPort()}`;
  const port = daemonHttpPort(daemonUrl);
  const healthUrl = healthUrlFor(daemonUrl);
  if (
    !isHttpDaemonUrl(daemonUrl) ||
    !isLocalDaemonHost(daemonUrl) ||
    port === null ||
    healthUrl === null
  ) {
    console.error('Invalid daemon URL for the supervisor.');
    return { exitCode: 1 };
  }

  const entry = process.argv[1];
  if (entry === undefined) {
    console.error('Cannot resolve the CLI entry point.');
    return { exitCode: 1 };
  }

  const runId = randomUUID();
  const convexUrl = getConvexUrl();
  removeStaleStopRequests();

  let stopRequested = false;
  const sleepWaiters = new Set<() => void>();

  const supervisor = createMainSupervisor({
    runId,
    supervisorPid: process.pid,
    startMarker: processStartMarker(process.pid),
    readyTimeoutMs: DAEMON_READY_TIMEOUT_MS,
    stableRunMs: DAEMON_STABLE_RUN_MS,
    baseDelayMs: DAEMON_SUPERVISION_BASE_DELAY_MS,
    maxDelayMs: DAEMON_SUPERVISION_MAX_DELAY_MS,
    maxRestarts: DAEMON_MAX_CONSECUTIVE_RESTARTS,
    log: (line) => console.log(`[supervisor] ${line}`),
    // fallow-ignore-next-line complexity
    spawnWorker: ({ runId: workerRunId }) => {
      const args = [
        entry,
        'machine',
        'daemon',
        'start',
        ...(options.ownerUserId === undefined ? [] : ['--owner-user-id', options.ownerUserId]),
      ];
      const child = spawn(process.execPath, args, {
        stdio: 'inherit',
        env: buildChatroomSpawnEnv(convexUrl, {
          CHATROOM_LOCAL_WEB_PORT: String(port),
          CHATROOM_DAEMON_SUPERVISED: '1',
          CHATROOM_DAEMON_RUN_ID: workerRunId,
        }),
      });
      const exited = new Promise<SupervisorWorkerExit>((resolve) => {
        child.on('exit', (code, signal) => resolve({ code, signal }));
        child.on('error', () => resolve({ code: 1, signal: null }));
      });
      return { pid: child.pid ?? null, exited };
    },
    probeReady: (workerPid) =>
      waitForWorkerHealth({
        url: healthUrl,
        workerPid,
        timeoutMs: WORKER_READY_PROBE_TIMEOUT_MS,
      }),
    killWorker: (pid, signal) => {
      try {
        process.kill(pid, signal);
      } catch {
        // Worker already exited.
      }
    },
    readStopRequest: () => hasStopRequest(runId),
    writeState: writeSupervisorState,
    now: Date.now,
    sleep: (ms) =>
      new Promise((resolve) => {
        if (stopRequested) {
          resolve('stopped');
          return;
        }
        let settled = false;
        const finish = (value: 'elapsed' | 'stopped'): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          sleepWaiters.delete(onStop);
          resolve(value);
        };
        const onStop = (): void => finish('stopped');
        const timer = setTimeout(() => finish('elapsed'), ms);
        sleepWaiters.add(onStop);
      }),
    onStopSignal: (handler) => {
      const onSignal = (): void => {
        stopRequested = true;
        for (const waiter of [...sleepWaiters]) waiter();
        handler();
      };
      process.on('SIGTERM', onSignal);
      process.on('SIGINT', onSignal);
      process.on('SIGHUP', onSignal);
      return () => {
        process.off('SIGTERM', onSignal);
        process.off('SIGINT', onSignal);
        process.off('SIGHUP', onSignal);
      };
    },
  });

  const result = await supervisor.run();
  removeStopRequest(runId);
  return result;
}
