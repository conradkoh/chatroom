/**
 * Read the host's GitHub token for one copied ephemeral workspace.
 *
 * `gh auth token` is spawned with an argument array and no shell, so no token
 * value can become an argument. The read is time-bounded and never throws: a
 * missing `gh`, an unauthenticated `gh`, or an expired deadline becomes a named
 * reason plus one warning code the backend can store. Setup reports a missing
 * token as one warning and continues, because a workspace without a GitHub
 * token is still usable.
 *
 * The token value is returned to the caller only. Nothing in this module logs
 * it, and no error message includes it.
 */

import { spawn } from 'node:child_process';

import type { EphemeralCredentialWarning } from '@workspace/backend/src/domain/entities/ephemeral-start.js';

/** Default deadline for `gh auth token`. */
const GITHUB_TOKEN_TIMEOUT_MS = 5_000;
/** Grace after SIGTERM, so a child that ignores the signal cannot hold create open. */
const KILL_ESCALATION_MS = 250;
/** A token is short. Cap the capture so a misbehaving command cannot grow it. */
const MAX_OUTPUT_BYTES = 64 * 1024;

export interface HostCommandResult {
  /** Exit code, or null when the command did not exit. */
  exitCode: number | null;
  stdout: string;
  /** True when the command exceeded the deadline and was stopped. */
  timedOut: boolean;
  /** True when the executable is absent. */
  missing: boolean;
}

/** The substitutable boundary over one host command. */
export type HostCommandRunner = (
  command: string,
  args: readonly string[],
  timeoutMs: number
) => Promise<HostCommandResult>;

export type GitHubTokenRead =
  { token: string } | { token: null; reason: string; code: EphemeralCredentialWarning };

/** The substitutable boundary over the host GitHub token. */
export type GitHubTokenReader = (options?: { timeoutMs?: number }) => Promise<GitHubTokenRead>;

/** The real adapter: one bounded, shell-free child process. */
const runHostCommand: HostCommandRunner = (command, args, timeoutMs) =>
  new Promise((resolve) => {
    const child = spawn(command, [...args], {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
      // One process group, so the deadline stops the command and every child it
      // started. A leftover child that holds the output pipe would otherwise
      // keep the read open past the deadline.
      detached: true,
    });

    let stdout = '';
    let timedOut = false;
    let settled = false;
    let escalation: NodeJS.Timeout | undefined;

    const finish = (result: HostCommandResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (escalation !== undefined) clearTimeout(escalation);
      resolve(result);
    };

    /** Signal the whole group. A group that already exited needs no signal. */
    const signalGroup = (signal: NodeJS.Signals): void => {
      const pid = child.pid;
      if (pid === undefined) return;
      try {
        process.kill(-pid, signal);
      } catch {
        // The group is already gone.
      }
    };

    const timer = setTimeout(() => {
      timedOut = true;
      signalGroup('SIGTERM');
      escalation = setTimeout(() => signalGroup('SIGKILL'), KILL_ESCALATION_MS);
    }, timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length >= MAX_OUTPUT_BYTES) return;
      stdout += chunk.toString('utf8');
    });
    // Drain stderr so a full pipe cannot block the child, and keep nothing. The
    // command can print a credential; its error text never reaches a reason.
    child.stderr?.resume();

    child.once('error', (error) => {
      finish({
        exitCode: null,
        stdout,
        timedOut,
        missing: (error as NodeJS.ErrnoException).code === 'ENOENT',
      });
    });
    child.once('close', (exitCode) => {
      finish({ exitCode, stdout, timedOut, missing: false });
    });
  });

/** Turn one command result into a token or a reason that names the failure. */
// fallow-ignore-next-line complexity
function interpretGitHubToken(result: HostCommandResult, timeoutMs: number): GitHubTokenRead {
  if (result.missing) {
    return { token: null, reason: 'the gh command is not installed', code: 'gh-missing' };
  }
  if (result.timedOut) {
    return {
      token: null,
      reason: `gh auth token did not finish in ${timeoutMs} ms`,
      code: 'gh-check-failed',
    };
  }
  if (result.exitCode !== 0) {
    return { token: null, reason: 'gh is not authenticated', code: 'gh-unauthenticated' };
  }
  const value = result.stdout.trim();
  if (value.length === 0) {
    return { token: null, reason: 'gh auth token printed no token', code: 'gh-check-failed' };
  }
  if (!/^\S+$/.test(value)) {
    return {
      token: null,
      reason: 'gh auth token printed an unexpected value',
      code: 'gh-check-failed',
    };
  }
  return { token: value };
}

/** Read the host GitHub token. Never throws. */
export async function readHostGitHubToken(
  options: { timeoutMs?: number; run?: HostCommandRunner } = {}
): Promise<GitHubTokenRead> {
  const timeoutMs = options.timeoutMs ?? GITHUB_TOKEN_TIMEOUT_MS;
  const run = options.run ?? runHostCommand;
  let result: HostCommandResult;
  try {
    result = await run('gh', ['auth', 'token'], timeoutMs);
  } catch {
    return { token: null, reason: 'the GitHub token read failed', code: 'gh-check-failed' };
  }
  return interpretGitHubToken(result, timeoutMs);
}
