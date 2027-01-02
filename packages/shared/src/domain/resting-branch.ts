/**
 * Resting-branch rule shared by the backend head write and the webapp branch
 * label. A resting branch is the branch a workspace rests on: the resolved
 * repository default branch, or the main/master fallback when the remote HEAD
 * is unknown.
 */

export const FALLBACK_RESTING_BRANCHES: readonly string[] = ['main', 'master'];

/**
 * True when `branch` is resting: it is the resolved default branch, else main
 * or master. Blank and detached (`HEAD`) are never resting.
 */
export function isRestingBranch(
  branch: string | null | undefined,
  defaultBranch: string | null | undefined
): boolean {
  const name = branch?.trim();
  if (!name || name === 'HEAD') return false;
  const resolved = defaultBranch?.trim();
  return resolved ? name === resolved : FALLBACK_RESTING_BRANCHES.includes(name);
}
