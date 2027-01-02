/**
 * Resting-branch rule shared by the backend head write and the webapp branch
 * label. A resting branch is the branch a workspace rests on: the resolved
 * repository default branch, or the main/master fallback when the remote HEAD
 * is unknown.
 */

export const FALLBACK_RESTING_BRANCHES = ['main', 'master'] as const;

/** Resting set: the resolved default branch alone, else main and master. */
export function getRestingBranches(defaultBranch: string | null | undefined): ReadonlySet<string> {
  const trimmed = defaultBranch?.trim();
  return trimmed ? new Set([trimmed]) : new Set(FALLBACK_RESTING_BRANCHES);
}

/** True when `branch` is resting. Blank and detached (`HEAD`) are never resting. */
export function isRestingBranch(
  branch: string | null | undefined,
  defaultBranch: string | null | undefined
): boolean {
  const name = branch?.trim();
  if (!name || name === 'HEAD') return false;
  return getRestingBranches(defaultBranch).has(name);
}
