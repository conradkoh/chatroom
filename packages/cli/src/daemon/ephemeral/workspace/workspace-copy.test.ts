/**
 * Workspace copy — the isolation boundary.
 *
 * The git path copies modified and untracked files without Git objects; the
 * plain path produces the same tree and skips `.git` and `node_modules`. The
 * destination is always replaced, never appended.
 */

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { workspaceDirForChatroom } from '../paths.js';
import type { RunCommandResult, WorkspaceCommand } from './workspace-copy.js';
import { copyWorkspace, detectGitAvailable, removeWorkspaceDir } from './workspace-copy.js';

function result(code: number, stdout = '', stderr = ''): RunCommandResult {
  return { code, stdout, stderr };
}

/** A git runner that answers `ls-files` with the given paths. */
function gitRunner(paths: string[]): WorkspaceCommand {
  return async (_command, args) => {
    if (args.includes('--is-inside-work-tree')) return result(0, 'true\n');
    if (args.includes('ls-files')) return result(0, `${paths.join('\0')}\0`);
    return result(1, '', 'unexpected git call');
  };
}

describe('copyWorkspace', () => {
  let root: string;
  let source: string;
  let target: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'workspace-copy-'));
    source = join(root, 'source');
    target = join(root, 'target');
    await mkdir(join(source, 'src'), { recursive: true });
    await writeFile(join(source, 'src', 'index.ts'), 'export const value = 1;\n');
    await writeFile(join(source, 'README.md'), '# source\n');
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('copies the working tree with the plain fallback and skips git and node_modules', async () => {
    await mkdir(join(source, '.git'), { recursive: true });
    await writeFile(join(source, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    await mkdir(join(source, 'node_modules'), { recursive: true });
    await writeFile(join(source, 'node_modules', 'dep.js'), 'module.exports = 1;\n');

    const copied = await copyWorkspace({
      sourceDir: source,
      targetDir: target,
      gitAvailable: false,
    });
    expect(copied).toMatchObject({ ok: true, strategy: 'plain' });
    if (!copied.ok) return;
    expect(copied.files).toBe(2);
    expect(await readFile(join(target, 'src', 'index.ts'), 'utf8')).toBe(
      'export const value = 1;\n'
    );
    expect(await readFile(join(target, 'README.md'), 'utf8')).toBe('# source\n');
    await expect(readFile(join(target, '.git', 'HEAD'), 'utf8')).rejects.toBeTruthy();
    await expect(readFile(join(target, 'node_modules', 'dep.js'), 'utf8')).rejects.toBeTruthy();
  });

  it('copies uncommitted and untracked files on the git path without git objects', async () => {
    await writeFile(join(source, 'untracked.txt'), 'new file\n');
    await writeFile(join(source, 'src', 'index.ts'), 'export const value = 2;\n');

    const copied = await copyWorkspace({
      sourceDir: source,
      targetDir: target,
      gitAvailable: true,
      run: gitRunner(['README.md', 'src/index.ts', 'untracked.txt', 'deleted.ts']),
    });
    expect(copied).toMatchObject({ ok: true, strategy: 'git', files: 4 });
    expect(await readFile(join(target, 'src', 'index.ts'), 'utf8')).toBe(
      'export const value = 2;\n'
    );
    expect(await readFile(join(target, 'untracked.txt'), 'utf8')).toBe('new file\n');
    // A tracked file deleted in the work tree is skipped, not failed.
    await expect(readFile(join(target, 'deleted.ts'), 'utf8')).rejects.toBeTruthy();
  });

  it('falls back to the plain copy when git fails', async () => {
    const copied = await copyWorkspace({
      sourceDir: source,
      targetDir: target,
      gitAvailable: true,
      run: async (_command, args) => {
        if (args.includes('--is-inside-work-tree')) return result(0, 'true\n');
        return result(1, '', 'fatal: not a git repository');
      },
    });
    expect(copied).toMatchObject({ ok: true, strategy: 'plain' });
  });

  it('reports a missing source as workspace-missing', async () => {
    await expect(
      copyWorkspace({
        sourceDir: join(root, 'missing'),
        targetDir: target,
        gitAvailable: false,
      })
    ).resolves.toMatchObject({ ok: false, cause: 'workspace-missing' });
  });

  it('reports an overlapping destination as workspace-copy-failed', async () => {
    await expect(
      copyWorkspace({
        sourceDir: source,
        targetDir: join(source, 'inside'),
        gitAvailable: false,
      })
    ).resolves.toMatchObject({ ok: false, cause: 'workspace-copy-failed' });
    await expect(
      copyWorkspace({
        sourceDir: join(source, 'src'),
        targetDir: source,
        gitAvailable: false,
      })
    ).resolves.toMatchObject({ ok: false, cause: 'workspace-copy-failed' });
  });

  it('replaces a target with previous contents instead of appending', async () => {
    await mkdir(target, { recursive: true });
    await writeFile(join(target, 'stale.txt'), 'old\n');

    const copied = await copyWorkspace({
      sourceDir: source,
      targetDir: target,
      gitAvailable: false,
    });
    expect(copied.ok).toBe(true);
    await expect(readFile(join(target, 'stale.txt'), 'utf8')).rejects.toBeTruthy();
  });
});

describe('detectGitAvailable', () => {
  it('is true when git answers and false when the command fails', async () => {
    await expect(detectGitAvailable(async () => result(0, 'git version 2.0.0'))).resolves.toBe(
      true
    );
    await expect(detectGitAvailable(async () => result(1))).resolves.toBe(false);
    await expect(
      detectGitAvailable(async () => {
        throw new Error('spawn git ENOENT');
      })
    ).resolves.toBe(false);
  });
});

describe('removeWorkspaceDir', () => {
  it('removes one chatroom directory and tolerates a missing one', async () => {
    const home = await mkdtemp(join(tmpdir(), 'workspace-home-'));
    const dir = workspaceDirForChatroom('chatroom-1', home);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'file.txt'), 'x\n');

    await removeWorkspaceDir('chatroom-1', home);
    await expect(readFile(join(dir, 'file.txt'), 'utf8')).rejects.toBeTruthy();
    await expect(removeWorkspaceDir('chatroom-1', home)).resolves.toBeUndefined();
    await rm(home, { recursive: true, force: true });
  });

  it('refuses a key that could escape the workspaces directory', () => {
    expect(() => workspaceDirForChatroom('../escape')).toThrow('Invalid workspace key');
  });
});
