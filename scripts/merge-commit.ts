#!/usr/bin/env bun
/**
 * Reports whether the commit being created completes a merge.
 *
 * `.husky/pre-commit` runs the two fork-only audits (`check-upstream-modifications` and
 * `fallow audit`) only for authored commits. A merge commit joins history that each parent
 * already validated on its own branch, and the staged diff against the first parent holds the
 * whole merged branch. The audits would report that existing debt as new. Convex codegen and
 * lint-staged still run on the merged tree.
 *
 * Exits 0 when `MERGE_HEAD` exists (a merge is in progress), 1 otherwise, so the hook can
 * branch on it.
 */
import { spawnSync } from 'node:child_process';

/** True when `git` reports an unfinished merge in `cwd`, so `git commit` is completing a merge. */
export function isMergeInProgress(cwd: string): boolean {
  const result = spawnSync('git', ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], {
    cwd,
    stdio: 'ignore',
  });
  return result.status === 0;
}

if (import.meta.main) {
  process.exit(isMergeInProgress(process.cwd()) ? 0 : 1);
}
