/**
 * `daemon.gitClone` command — start one background clone without blocking the command chain.
 * The job runner owns the in-flight registry for one handler instance; dedup by event id stays
 * on the dispatch tracker.
 */

import {
  createGitCloneJobRunner,
  type GitCloneJobDeps,
  type StartGitCloneOutcome,
} from './run-git-clone-job.js';
import { getErrorMessage } from '../../../utils/convex-error.js';

export interface GitCloneJobRunnerPort {
  start(
    deps: GitCloneJobDeps,
    input: { requestId: string; repoUrl: string; targetPath: string }
  ): StartGitCloneOutcome;
}

export interface StartGitCloneJobDeps {
  /** Builds the job's backend-reporting ports for one request. */
  createJobDeps(requestId: string): GitCloneJobDeps;
  log?: ((message: string) => void) | undefined;
  warn?: ((message: string) => void) | undefined;
}

export interface StartGitCloneJobEvent {
  requestId: string;
  repoUrl: string;
  targetPath: string;
}

/** Same format as the entry layer's `formatTimestamp`. Domain code does not import from entry. */
function formatTimestamp(): string {
  return new Date().toISOString().replace('T', ' ').substring(0, 19);
}

/**
 * Creates the job starter and the in-flight registry it owns for one handler instance.
 * The starter returns before the clone settles.
 */
export function createStartGitCloneJob(
  deps: StartGitCloneJobDeps
): (event: StartGitCloneJobEvent) => void {
  const runner: GitCloneJobRunnerPort = createGitCloneJobRunner();
  const log = deps.log ?? console.log;
  const warn = deps.warn ?? console.warn;
  return (event) => {
    const jobDeps = deps.createJobDeps(event.requestId);
    // The job must NOT be awaited: the inbox serializes MACHINE_COMMAND_KEY work and acks only
    // after this handler returns, so awaiting a long clone would stall every command.
    const outcome = runner.start(jobDeps, {
      requestId: event.requestId,
      repoUrl: event.repoUrl,
      targetPath: event.targetPath,
    });
    if (outcome === 'duplicate') return; // Same request redelivered while its clone still runs.
    if (outcome === 'busy') {
      void jobDeps
        .reportResult({
          status: 'failed',
          errorCode: 'target_not_empty',
          errorMessage: 'A clone into this folder is already in progress',
        })
        .catch((error: unknown) =>
          warn(`[${formatTimestamp()}] ⚠️  Git clone failed: ${getErrorMessage(error)}`)
        );
      return;
    }
    log(`[${formatTimestamp()}] 📥 Git clone requested → ${event.targetPath}`);
  };
}
