#!/usr/bin/env bun
/**
 * Decides whether a push runs the suites.
 *
 * `git push` feeds the `pre-push` hook one line per pushed ref:
 *
 *     <local ref> <local sha> <remote ref> <remote sha>
 *
 * Only a push that updates `refs/heads/master` runs the suites. A branch push is verified by its
 * pull request (`.github/workflows/ci.yml`, `e2e.yml`), and lint, autofix and the fallow audit
 * already ran at commit time. A direct push to `master` is the release gate, so it runs
 * everything, in every workspace.
 *
 * Exits 0 when the push updates master, 1 otherwise, so the hook can branch on it.
 */
import { readFileSync } from 'node:fs';

export const MASTER_REF = 'refs/heads/master';

/** True when any ref-update line in the hook's stdin updates `refs/heads/master`. */
export function updatesMaster(refUpdates: string): boolean {
  return refUpdates
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .some((fields) => fields[2] === MASTER_REF);
}

if (import.meta.main) {
  const [refUpdatesFile] = process.argv.slice(2);
  const refUpdates = refUpdatesFile ? readFileSync(refUpdatesFile, 'utf8') : '';
  process.exit(updatesMaster(refUpdates) ? 0 : 1);
}
