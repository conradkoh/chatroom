/**
 * Machine daemon supervisor state record.
 *
 * The supervisor owns `~/.chatroom/daemon-<urlHash>.supervisor.json` and is its
 * only writer. These pure types are shared by the supervisor use case and the
 * machine-local file adapter.
 */

import type { DaemonSupervisorPhase } from '@workspace/shared/domain/daemon-lifecycle';

export type { DaemonSupervisorPhase } from '@workspace/shared/domain/daemon-lifecycle';

/** The last worker stop that counted as a crash. */
export type DaemonSupervisorLastFailure = {
  code: 'not_ready' | 'exited' | 'signalled';
  exitCode: number | null;
  signal: string | null;
};

/** The terminal failure the supervisor records when the restart limit is reached. */
export type DaemonSupervisorFailure = {
  code: 'RESTART_LIMIT_REACHED';
  detail: string;
};

/** Everything the supervisor writes to its state file. */
export type DaemonSupervisorState = {
  version: 1;
  runId: string;
  supervisorPid: number;
  supervisorStartMarker: string | null;
  workerPid: number | null;
  phase: DaemonSupervisorPhase;
  restartCount: number;
  lastRestartAt: number | null;
  consecutiveCrashes: number;
  maxConsecutiveRestarts: number;
  lastFailure: DaemonSupervisorLastFailure | null;
  failure: DaemonSupervisorFailure | null;
  updatedAt: number;
};
