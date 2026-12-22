/**
 * Run one claimed host-only start request.
 *
 * The host copies the parent workspace to a per-chatroom folder, writes the
 * GitHub credential helper when a host token is available, reports the copy,
 * registers the copied workspace on the source machine, reports the credential
 * warning when there is one, and completes ready. No Docker call, image pull,
 * container or machine credential runs.
 *
 * Any failure removes the copied folder and writes one failed terminal outcome.
 * A progress write that fails three times is a warning. If a step report stays
 * undelivered, the backend rejects a later `ready` completion because not every
 * step succeeded. That error propagates, and the lease sweep requeues or times
 * out the request so the user can retry.
 */

import type { EphemeralCredentialWarning } from '@workspace/backend/src/domain/entities/ephemeral-start.js';

import { readHostGitHubToken } from '../credentials/github-token.js';
import type { GitHubTokenRead } from '../credentials/github-token.js';
import type { HostDeps } from '../deps.js';
import { workspaceDirForChatroom } from '../paths.js';
import { categoryFor } from './error-category.js';
import type { StartCategory } from './error-category.js';
import { transitionsFor, type HostStartMilestone } from './progress-mapper.js';
import type {
  ClaimedStartSetup,
  EphemeralStartRequestId,
  StartRequestClient,
} from './start-request-client.js';
import {
  copyWorkspace,
  detectGitAvailable,
  removeWorkspaceDir,
  writeGitHubCredentialHelper,
} from '../workspace/workspace-copy.js';

/** How many times one progress write is retried before it is warned. */
const PROGRESS_WRITE_ATTEMPTS = 3;

export interface ExecuteStartRequestInput {
  requestId: EphemeralStartRequestId;
  deps: HostDeps;
  client: StartRequestClient;
  /** Present when the request belongs to an ephemeral chatroom setup. */
  setup?: ClaimedStartSetup;
  warn?: (message: string) => void;
}

/** The result of copying one workspace and applying its host credential helper. */
type CopyAndHelperResult =
  | {
      ok: true;
      workingDir: string;
      credentialWarning?: EphemeralCredentialWarning;
      warnings: string[];
    }
  | { ok: false; detail: string; category: StartCategory; warnings: string[] };

/** Run one async write up to `attempts` times. Never throws; returns the last error. */
async function runWithRetries<T>(
  write: () => Promise<T>,
  attempts = PROGRESS_WRITE_ATTEMPTS
): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return { ok: true, value: await write() };
    } catch (error) {
      lastError = error;
    }
  }
  return { ok: false, error: lastError };
}

/** Report one host milestone through the one milestone-to-step map. Never throws. */
async function reportMilestone(
  client: StartRequestClient,
  requestId: EphemeralStartRequestId,
  milestone: HostStartMilestone,
  warn: ((message: string) => void) | undefined
): Promise<void> {
  for (const transition of transitionsFor(milestone)) {
    const result = await runWithRetries(() =>
      client.reportStep({
        requestId,
        step: transition.step,
        state: transition.state,
      })
    );
    if (!result.ok) {
      warn?.(
        `Could not report step ${transition.step} for start request ${requestId}: ${(result.error as Error).message}`
      );
    }
  }
}

/** Report the one setup warning, retrying a transient backend failure. Never throws. */
async function reportCredentialWarning(
  client: StartRequestClient,
  chatroomId: ClaimedStartSetup['chatroomId'],
  warning: EphemeralCredentialWarning,
  warn: ((message: string) => void) | undefined
): Promise<void> {
  const result = await runWithRetries(() =>
    client.reportCredentialWarning({ chatroomId, warning })
  );
  if (!result.ok) {
    warn?.(
      `Could not report the credential warning for ${chatroomId}: ${(result.error as Error).message}`
    );
  }
}

/** Remove the copied workspace after a failed attempt. */
async function discardCopy(
  setup: ClaimedStartSetup,
  deps: HostDeps,
  warn: ((message: string) => void) | undefined
): Promise<void> {
  try {
    await removeWorkspaceDir(setup.chatroomId, deps.homeDir, deps.convexUrl);
  } catch (error) {
    warn?.(
      `Could not remove the copied workspace for ${setup.chatroomId}: ${(error as Error).message}`
    );
  }
}

/** Complete failed with one active workspace category. */
async function completeFailed(
  client: StartRequestClient,
  requestId: EphemeralStartRequestId,
  category: StartCategory
): Promise<void> {
  await client.complete({
    requestId,
    status: 'failed',
    errorCategory: category.errorCategory,
  });
}

/**
 * Read the host GitHub token. A throw inside the reader is a missing token,
 * never a failed copy: the workspace must still copy without GitHub access.
 */
async function readGitHubToken(deps: HostDeps): Promise<GitHubTokenRead> {
  const reader = deps.githubTokenReader ?? readHostGitHubToken;
  try {
    return await reader();
  } catch {
    return { token: null, reason: 'the GitHub token read failed', code: 'gh-check-failed' };
  }
}

/** Copy the setup workspace and apply its GitHub credential helper and warning. */
// fallow-ignore-next-line complexity
async function copyAndPrepareHelper(
  setup: ClaimedStartSetup,
  targetDir: string,
  deps: HostDeps
): Promise<CopyAndHelperResult> {
  const warnings: string[] = [];
  let copied;
  try {
    const gitAvailable = deps.gitAvailable ?? (await detectGitAvailable());
    copied = await copyWorkspace({
      sourceDir: setup.sourceWorkingDir,
      targetDir,
      gitAvailable,
    });
  } catch (error) {
    return {
      ok: false,
      detail: (error as Error).message,
      category: categoryFor('workspace-copy-failed'),
      warnings,
    };
  }
  if (!copied.ok) {
    return {
      ok: false,
      detail: copied.detail,
      category: categoryFor(copied.cause),
      warnings,
    };
  }

  warnings.push(...copied.notices);
  if (copied.gitMetadata === 'skipped-pointer' || copied.gitMetadata === 'skipped-worktree') {
    warnings.push(
      'The copied workspace has no repository: the parent uses a .git file or an external work tree.'
    );
  }

  const githubToken = await readGitHubToken(deps);
  if (githubToken.token === null) {
    warnings.push(`No GitHub token was available for the copied workspace: ${githubToken.reason}.`);
  }

  let helperApplied: boolean | undefined;
  if (githubToken.token !== null && copied.gitMetadata === 'copied') {
    helperApplied = await writeGitHubCredentialHelper({ targetDir });
    if (!helperApplied) warnings.push('The copied workspace has no GitHub credential helper.');
  }

  const credentialWarning: EphemeralCredentialWarning | undefined =
    copied.gitMetadata === 'skipped-no-git'
      ? 'git-missing'
      : githubToken.token === null
        ? githubToken.code
        : helperApplied === false
          ? 'gh-check-failed'
          : undefined;

  return {
    ok: true,
    workingDir: copied.workingDir,
    warnings,
    ...(credentialWarning === undefined ? {} : { credentialWarning }),
  };
}

/** Run one claimed request and write exactly one terminal outcome. */
// fallow-ignore-next-line complexity
export async function executeStartRequest(input: ExecuteStartRequestInput): Promise<void> {
  const warn = input.warn ?? input.deps.warn;
  const { setup } = input;

  if (setup === undefined) {
    warn?.(`Start request ${input.requestId} has no workspace setup to run.`);
    await completeFailed(input.client, input.requestId, categoryFor('workspace-missing'));
    return;
  }

  await reportMilestone(input.client, input.requestId, 'copy-workspace-running', warn);

  const targetDir = workspaceDirForChatroom(
    setup.chatroomId,
    setup.sourceWorkingDir,
    input.deps.homeDir,
    input.deps.convexUrl
  );
  let copied: CopyAndHelperResult;
  try {
    copied = await copyAndPrepareHelper(setup, targetDir, input.deps);
  } catch (error) {
    copied = {
      ok: false,
      detail: (error as Error).message,
      category: categoryFor('workspace-copy-failed'),
      warnings: [],
    };
  }

  if (!copied.ok) {
    for (const warning of copied.warnings) warn?.(warning);
    warn?.(`Start request ${input.requestId} copy failed: ${copied.detail}`);
    await discardCopy(setup, input.deps, warn);
    await completeFailed(input.client, input.requestId, copied.category);
    return;
  }

  for (const warning of copied.warnings) warn?.(warning);
  await reportMilestone(input.client, input.requestId, 'copy-workspace-succeeded', warn);
  await reportMilestone(input.client, input.requestId, 'register-workspace-running', warn);

  const registered = await runWithRetries(() =>
    input.client.markWorkspaceCopied({
      chatroomId: setup.chatroomId,
      workingDir: copied.workingDir,
    })
  );
  if (!registered.ok) {
    warn?.(
      `Could not register the copied workspace for ${setup.chatroomId}: ${(registered.error as Error).message}`
    );
    await discardCopy(setup, input.deps, warn);
    await completeFailed(input.client, input.requestId, categoryFor('workspace-register-failed'));
    return;
  }
  if (!registered.value) {
    warn?.(`The copied workspace for ${setup.chatroomId} was not registered.`);
    await discardCopy(setup, input.deps, warn);
    await completeFailed(input.client, input.requestId, categoryFor('workspace-register-failed'));
    return;
  }

  await reportMilestone(input.client, input.requestId, 'register-workspace-succeeded', warn);

  // The warning is a fact about the host, so it is written before the terminal
  // completion. A failed write is one warning; the request still completes.
  if (copied.credentialWarning !== undefined) {
    await reportCredentialWarning(input.client, setup.chatroomId, copied.credentialWarning, warn);
  }

  await input.client.complete({ requestId: input.requestId, status: 'ready' });
}
