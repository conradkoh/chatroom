/**
 * Command-run composition — builds the backend, process, and filesystem ports of the
 * `handle-command-run` use case from one daemon session.
 */

import { access } from 'node:fs/promises';

import { api, type Id } from '../../../api.js';
import type {
  ActionableCommandRuns,
  CommandRunBackendPort,
  CommandRunDeps,
  UpdateRunStatusInput,
} from '../../domain/usecase/handle-command-run.js';
import type { ObservedRunsState } from '../../domain/usecase/observe-command-runs.js';
import { createCommandRunProcessHost } from '../../infrastructure/local/process/command-run-process.js';
import type { ProcessManager } from '../../infrastructure/local/process/manager.js';
import {
  clearTrackedPids,
  trackChildPid,
  untrackChildPid,
} from '../../services/service-interfaces.js';
import type { DaemonSessionServiceShape } from '../daemon-services.js';

/** Session fields the command-run ports read. */
export type CommandRunSessionShape = Pick<
  DaemonSessionServiceShape,
  'sessionId' | 'machineId' | 'convexUrl' | 'backend'
>;

function runStatusArgs(
  session: CommandRunSessionShape,
  input: UpdateRunStatusInput
): Record<string, unknown> {
  return {
    sessionId: session.sessionId,
    machineId: session.machineId,
    runId: input.runId as Id<'chatroom_commandRunsV2'>,
    status: input.status,
    ...(input.pid === undefined ? {} : { pid: input.pid }),
    ...(input.exitCode === undefined ? {} : { exitCode: input.exitCode }),
    ...(input.terminationReason === undefined
      ? {}
      : { terminationReason: input.terminationReason }),
  };
}

/** Backend port for the command-run use cases; adds session and machine identity. */
export function createCommandRunBackendPort(
  session: CommandRunSessionShape
): CommandRunBackendPort {
  return {
    updateRunStatus: (input) =>
      session.backend.mutation(api.commands.updateRunStatus, runStatusArgs(session, input)),
    getRunStatus: (runId) =>
      session.backend.query(api.commands.getRunStatus, {
        sessionId: session.sessionId as DaemonSessionServiceShape['sessionId'],
        machineId: session.machineId,
        runId: runId as Id<'chatroom_commandRunsV2'>,
      }) as Promise<{ status: string } | null | undefined>,
    listActionableRuns: () =>
      session.backend.query(api.daemon.commands.listActionableCommandRuns, {
        sessionId: session.sessionId,
        machineId: session.machineId,
      }) as Promise<ActionableCommandRuns | null | undefined>,
  };
}

/** Builds the command-run deps over the session's one process manager and observed-run state. */
export function createCommandRunDeps(args: {
  session: CommandRunSessionShape;
  processManager: ProcessManager;
  observedRuns: ObservedRunsState;
}): CommandRunDeps {
  const { session, processManager, observedRuns } = args;
  return {
    machineId: session.machineId,
    backend: createCommandRunBackendPort(session),
    process: createCommandRunProcessHost({
      manager: processManager,
      observedRuns,
      orphanPids: {
        track: trackChildPid,
        untrack: untrackChildPid,
        clearAll: clearTrackedPids,
      },
      session: {
        sessionId: session.sessionId,
        machineId: session.machineId,
        convexUrl: session.convexUrl,
        backend: session.backend,
      },
    }),
    directoryExists: (workingDir) =>
      access(workingDir).then(
        () => true,
        () => false
      ),
  };
}
