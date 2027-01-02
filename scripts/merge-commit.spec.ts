import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';

import { isMergeInProgress } from './merge-commit';

// The script is the seam the pre-commit hook branches on, so each case drives both the
// exported check and the real script against a throwaway repository.
const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'merge-commit.ts');

function git(cwd: string, ...args: string[]): void {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  }
}

function writeFile(root: string, name: string, content: string): void {
  writeFileSync(join(root, name), content);
}

/** Exit code the hook sees: 0 while a merge is in progress, 1 for an authored commit. */
function runScript(cwd: string): number | null {
  return spawnSync(process.execPath, [SCRIPT], { cwd, encoding: 'utf8' }).status;
}

/** A repo whose `feature` branch conflicts with `master` on `shared.txt`. */
function createConflictingMerge(root: string): void {
  git(root, 'init', '-q', '-b', 'master');
  writeFile(root, 'shared.txt', 'base\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  git(root, 'checkout', '-q', '-b', 'feature');
  writeFile(root, 'shared.txt', 'feature\n');
  git(root, 'commit', '-q', '-am', 'feature change');
  git(root, 'checkout', '-q', 'master');
  writeFile(root, 'shared.txt', 'master\n');
  git(root, 'commit', '-q', '-am', 'master change');
  git(root, 'checkout', '-q', 'feature');
  spawnSync('git', ['merge', '--no-edit', 'master'], { cwd: root, encoding: 'utf8' });
}

/** A repo where `git merge --no-commit` leaves a clean merge staged for the next commit. */
function createStagedMerge(root: string): void {
  git(root, 'init', '-q', '-b', 'master');
  writeFile(root, 'shared.txt', 'base\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  git(root, 'checkout', '-q', '-b', 'feature');
  writeFile(root, 'feature.txt', 'feature\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'feature change');
  git(root, 'checkout', '-q', 'master');
  writeFile(root, 'master.txt', 'master\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'master change');
  git(root, 'checkout', '-q', 'feature');
  git(root, 'merge', '--no-commit', 'master');
}

describe('merge-commit', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'merge-commit-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('reports an authored commit when no merge is in progress', () => {
    git(root, 'init', '-q', '-b', 'master');
    writeFile(root, 'shared.txt', 'base\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'base');

    expect(isMergeInProgress(root)).toBe(false);
    expect(runScript(root)).toBe(1);
  });

  it('reports a merge while a conflicted merge waits for its resolution commit', () => {
    createConflictingMerge(root);
    writeFile(root, 'shared.txt', 'resolved\n');
    git(root, 'add', 'shared.txt');

    expect(isMergeInProgress(root)).toBe(true);
    expect(runScript(root)).toBe(0);
  });

  it('reports a staged merge that `git merge --no-commit` left for the next commit', () => {
    createStagedMerge(root);

    expect(isMergeInProgress(root)).toBe(true);
    expect(runScript(root)).toBe(0);
  });

  it('reports an authored commit again after the merge commit exists', () => {
    createConflictingMerge(root);
    writeFile(root, 'shared.txt', 'resolved\n');
    git(root, 'add', 'shared.txt');
    git(root, 'commit', '-q', '--no-edit');

    expect(isMergeInProgress(root)).toBe(false);
    expect(runScript(root)).toBe(1);
  });
});
