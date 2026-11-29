/**
 * Seed a room workspace with a local clone of the parent's primary workspace at HEAD.
 *
 * A clone, not a worktree: a worktree's `.git` points outside the bind mount, so it would break
 * inside the container. Uncommitted parent changes are deliberately not copied. Re-running on an
 * existing clone is a no-op, so ensure is idempotent across daemon restarts.
 */

import * as fs from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { runGit, type CommandResult } from '../../git/run-command.js';

export type GitRunner = (args: string[], cwd: string) => Promise<CommandResult>;

export type SeedBreakoutWorkspaceResult =
  { ok: true; branch: string } | { ok: false; code: 'BREAKOUT_SEED_FAILED'; message: string };

/** `breakout/<first 8 characters of the room id>`. */
function breakoutSeedBranch(chatroomId: string): string {
  return `breakout/${chatroomId.slice(0, 8)}`;
}

function errorMessage(result: CommandResult): string {
  return 'error' in result ? result.error.message : `${result.stderr}${result.stdout}`.trim();
}

async function isCloned(targetDir: string): Promise<boolean> {
  return fs.access(join(targetDir, '.git')).then(
    () => true,
    () => false
  );
}

function seedFailure(message: string): SeedBreakoutWorkspaceResult {
  return { ok: false, code: 'BREAKOUT_SEED_FAILED', message };
}

/** Reads the parent HEAD commit, the only thing the clone is taken from. */
async function readParentHead(
  git: GitRunner,
  sourceWorkingDir: string
): Promise<string | SeedBreakoutWorkspaceResult> {
  const head = await git(['rev-parse', 'HEAD'], sourceWorkingDir);
  if ('error' in head) return seedFailure(`Cannot read the parent HEAD: ${errorMessage(head)}`);
  const sha = head.stdout.trim();
  return sha ? sha : seedFailure('The parent HEAD is empty.');
}

/** The parent's origin URL, or null when the parent has no origin. */
async function readOriginUrl(git: GitRunner, sourceWorkingDir: string): Promise<string | null> {
  const origin = await git(['remote', 'get-url', 'origin'], sourceWorkingDir);
  return 'error' in origin ? null : origin.stdout.trim() || null;
}

/** Keeps the parent's origin when it has one, otherwise drops the clone's origin. No sync back. */
async function alignOrigin(
  git: GitRunner,
  targetDir: string,
  originUrl: string | null
): Promise<CommandResult> {
  return originUrl
    ? git(['remote', 'set-url', 'origin', originUrl], targetDir)
    : git(['remote', 'remove', 'origin'], targetDir);
}

export async function seedBreakoutWorkspace(
  deps: { git?: GitRunner | undefined },
  input: { sourceWorkingDir: string; targetDir: string; chatroomId: string }
): Promise<SeedBreakoutWorkspaceResult> {
  const git: GitRunner = deps.git ?? ((args, cwd) => runGit(args, cwd));
  const branch = breakoutSeedBranch(input.chatroomId);

  // Idempotent: an existing clone is left exactly as it is (it may hold the room's own commits).
  if (await isCloned(input.targetDir)) return { ok: true, branch };

  return cloneAtParentHead(git, { ...input, branch });
}

/** Clones the parent (no checkout) at its HEAD, then checks the room branch out there. */
async function cloneAtParentHead(
  git: GitRunner,
  input: { sourceWorkingDir: string; targetDir: string; branch: string }
): Promise<SeedBreakoutWorkspaceResult> {
  const headSha = await readParentHead(git, input.sourceWorkingDir);
  if (typeof headSha !== 'string') return headSha;
  const originUrl = await readOriginUrl(git, input.sourceWorkingDir);

  const parentDir = dirname(input.targetDir);
  await fs.mkdir(parentDir, { recursive: true });
  const clone = await git(
    ['clone', '--no-checkout', input.sourceWorkingDir, input.targetDir],
    parentDir
  );
  if ('error' in clone) return seedFailure(`git clone failed: ${errorMessage(clone)}`);

  return checkOutRoomBranch(git, {
    targetDir: input.targetDir,
    originUrl,
    headSha,
    branch: input.branch,
  });
}

/** Points the clone's origin at the parent's, then checks the room branch out at the parent HEAD. */
async function checkOutRoomBranch(
  git: GitRunner,
  target: { targetDir: string; originUrl: string | null; headSha: string; branch: string }
): Promise<SeedBreakoutWorkspaceResult> {
  const remote = await alignOrigin(git, target.targetDir, target.originUrl);
  if ('error' in remote) return seedFailure(`git remote update failed: ${errorMessage(remote)}`);

  const checkout = await git(['checkout', '-b', target.branch, target.headSha], target.targetDir);
  if ('error' in checkout) return seedFailure(`git checkout failed: ${errorMessage(checkout)}`);

  return { ok: true, branch: target.branch };
}
