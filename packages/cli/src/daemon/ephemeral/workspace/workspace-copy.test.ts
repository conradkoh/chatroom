/**
 * Workspace copy — the isolation boundary.
 *
 * Both paths copy modified and untracked files and skip `node_modules`. After
 * the files, the source `.git` is copied once so the child has a repository
 * with the parent's remotes. The destination is always replaced, never
 * appended.
 */

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { workspaceDirForChatroom, workspacesDir } from '../paths.js';
import type { RunCommandResult, WorkspaceCommand } from './workspace-copy.js';
import {
  copyWorkspace,
  detectGitAvailable,
  removeWorkspaceDir,
  writeGitHubCredentialHelper,
} from './workspace-copy.js';

const HOST_HAS_GIT = await detectGitAvailable();

/** Run one real git command on the host and return its trimmed stdout. */
function gitIn(cwd: string, args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.email=copy@example.com', '-c', 'user.name=Copy', ...args],
    { cwd, encoding: 'utf8' }
  ).trim();
}

function result(code: number, stdout = '', stderr = ''): RunCommandResult {
  return { code, stdout, stderr };
}

/** Every symbolic link below `dir`, so a test can prove the copy holds none. */
async function symlinksUnder(dir: string): Promise<string[]> {
  const found: string[] = [];
  async function walk(current: string): Promise<void> {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isSymbolicLink()) {
        found.push(path);
        continue;
      }
      if (entry.isDirectory()) await walk(path);
    }
  }
  await walk(dir);
  return found;
}

/** A git runner that answers `ls-files` with the given paths. */
function gitRunner(paths: string[]): WorkspaceCommand {
  return async (_command, args) => {
    if (args.includes('--is-inside-work-tree')) return result(0, 'true\n');
    if (args.includes('ls-files')) return result(0, `${paths.join('\0')}\0`);
    // No repository sets `core.worktree`, so the guard reads an unset key.
    if (args.includes('config')) return result(1);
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
    expect(copied).toMatchObject({
      ok: true,
      strategy: 'plain',
      files: 2,
      // Without git the metadata cannot be probed, so the copy has no repository.
      gitMetadata: 'skipped-no-git',
    });
    if (!copied.ok) return;
    expect(await readFile(join(target, 'src', 'index.ts'), 'utf8')).toBe(
      'export const value = 1;\n'
    );
    expect(await readFile(join(target, 'README.md'), 'utf8')).toBe('# source\n');
    await expect(readFile(join(target, '.git', 'HEAD'), 'utf8')).rejects.toBeTruthy();
    await expect(readFile(join(target, 'node_modules', 'dep.js'), 'utf8')).rejects.toBeTruthy();
  });

  it('copies uncommitted and untracked files on the git path', async () => {
    await writeFile(join(source, 'untracked.txt'), 'new file\n');
    await writeFile(join(source, 'src', 'index.ts'), 'export const value = 2;\n');

    const copied = await copyWorkspace({
      sourceDir: source,
      targetDir: target,
      gitAvailable: true,
      run: gitRunner(['README.md', 'src/index.ts', 'untracked.txt', 'deleted.ts']),
    });
    expect(copied).toMatchObject({
      ok: true,
      strategy: 'git',
      files: 4,
      gitMetadata: 'absent',
    });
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

describe('copyWorkspace git metadata', () => {
  const ORIGIN = 'https://github.com/example/parent.git';
  let root: string;
  let source: string;
  let target: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'workspace-copy-git-'));
    source = join(root, 'source');
    target = join(root, 'target');
    await mkdir(join(source, 'src'), { recursive: true });
    await writeFile(join(source, 'src', 'index.ts'), 'export const value = 1;\n');
    await writeFile(join(source, 'README.md'), '# source\n');
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  /** A real repository with one remote, one commit and a work tree. */
  function seedRepo(): void {
    gitIn(source, ['init', '-q']);
    gitIn(source, ['remote', 'add', 'origin', ORIGIN]);
    gitIn(source, ['add', 'README.md', 'src/index.ts']);
    gitIn(source, ['commit', '-qm', 'base']);
  }

  it.skipIf(!HOST_HAS_GIT)(
    'keeps the parent repository, its remotes and the working tree state',
    async () => {
      seedRepo();
      await writeFile(join(source, 'README.md'), '# source\nedited\n');
      await writeFile(join(source, 'untracked.txt'), 'new file\n');
      await writeFile(join(source, '.gitignore'), 'ignored/\nnode_modules/\n');
      await mkdir(join(source, 'ignored'), { recursive: true });
      await writeFile(join(source, 'ignored', 'local.env'), 'SECRET=1\n');
      await mkdir(join(source, 'node_modules'), { recursive: true });
      await writeFile(join(source, 'node_modules', 'dep.js'), 'module.exports = 1;\n');
      // Stale process state never travels with the repository.
      await writeFile(join(source, '.git', 'index.lock'), '');

      const copied = await copyWorkspace({
        sourceDir: source,
        targetDir: target,
        gitAvailable: true,
      });

      expect(copied).toMatchObject({
        ok: true,
        strategy: 'git',
        gitMetadata: 'copied',
        workingDir: target,
      });
      expect(gitIn(target, ['rev-parse', '--is-inside-work-tree'])).toBe('true');
      expect(gitIn(target, ['remote', '-v'])).toContain(ORIGIN);
      const status = gitIn(target, ['status', '--porcelain']);
      expect(status).toContain('README.md');
      expect(status).toContain('untracked.txt');
      expect(existsSync(join(target, '.git', 'index.lock'))).toBe(false);
      expect(existsSync(join(target, '.git', 'config'))).toBe(true);
      // Ignored files and dependencies stay out of the copy.
      expect(existsSync(join(target, 'ignored', 'local.env'))).toBe(false);
      expect(existsSync(join(target, 'node_modules', 'dep.js'))).toBe(false);

      // Editing the copy never changes the parent.
      await writeFile(join(target, 'README.md'), '# child\n');
      expect(await readFile(join(source, 'README.md'), 'utf8')).toBe('# source\nedited\n');
    }
  );

  it.skipIf(!HOST_HAS_GIT)('materialises objects borrowed by a shared clone', async () => {
    seedRepo();
    const shared = join(root, 'shared');
    gitIn(root, ['clone', '-q', '--shared', source, shared]);
    const parentHead = gitIn(source, ['rev-parse', 'HEAD']);
    const parentStatus = gitIn(source, ['status', '--porcelain']);
    const alternatePath = await readFile(
      join(shared, '.git', 'objects', 'info', 'alternates'),
      'utf8'
    );
    expect(existsSync(join(shared, '.git', 'objects', 'info', 'alternates'))).toBe(true);

    const copied = await copyWorkspace({
      sourceDir: shared,
      targetDir: target,
      gitAvailable: true,
    });

    expect(copied).toMatchObject({ ok: true, gitMetadata: 'copied' });
    expect(existsSync(join(target, '.git', 'objects', 'info', 'alternates'))).toBe(false);
    expect(gitIn(target, ['rev-parse', 'HEAD'])).toBe(parentHead);
    expect(gitIn(target, ['status', '--porcelain'])).toBe('');
    await writeFile(join(target, 'README.md'), '# child edit\n');
    expect(gitIn(target, ['status', '--porcelain'])).toContain('README.md');

    expect(gitIn(source, ['rev-parse', 'HEAD'])).toBe(parentHead);
    expect(gitIn(source, ['status', '--porcelain'])).toBe(parentStatus);
    expect(await readFile(join(shared, '.git', 'objects', 'info', 'alternates'), 'utf8')).toBe(
      alternatePath
    );
    expect(await readFile(join(source, 'README.md'), 'utf8')).toBe('# source\n');
  });

  it.skipIf(!HOST_HAS_GIT)(
    'copies the repository root for a selected nested workspace',
    async () => {
      await mkdir(join(source, 'apps', 'webapp'), { recursive: true });
      await writeFile(join(source, 'apps', 'webapp', 'page.ts'), 'export const page = 1;\n');
      seedRepo();
      gitIn(source, ['add', 'apps/webapp/page.ts']);
      gitIn(source, ['commit', '-qm', 'add nested workspace']);
      const nestedWorkspace = join(source, 'apps', 'webapp');

      const copied = await copyWorkspace({
        sourceDir: nestedWorkspace,
        targetDir: target,
        gitAvailable: true,
      });

      expect(copied).toMatchObject({
        ok: true,
        strategy: 'git',
        gitMetadata: 'copied',
        workingDir: join(target, 'apps', 'webapp'),
      });
      expect(gitIn(join(target, 'apps', 'webapp'), ['log', '-1', '--format=%s'])).toBe(
        'add nested workspace'
      );
      expect(gitIn(join(target, 'apps', 'webapp'), ['status', '--porcelain'])).toBe('');
      await writeFile(join(target, 'apps', 'webapp', 'page.ts'), 'export const page = 2;\n');
      expect(gitIn(join(target, 'apps', 'webapp'), ['status', '--porcelain'])).toContain(
        'apps/webapp/page.ts'
      );
      expect(await readFile(join(nestedWorkspace, 'page.ts'), 'utf8')).toBe(
        'export const page = 1;\n'
      );
    }
  );

  it.skipIf(!HOST_HAS_GIT)(
    'materialises a .git symlink and drops an absolute hooks path',
    async () => {
      seedRepo();
      // A shared object store and shared hooks are both outside the copy. A
      // live link would let a child gc, fetch or commit write on the host.
      const sharedObjects = join(root, 'shared-objects');
      await rename(join(source, '.git', 'objects'), sharedObjects);
      await symlink(sharedObjects, join(source, '.git', 'objects'), 'dir');
      const sharedHooks = join(root, 'shared-hooks');
      await mkdir(sharedHooks, { recursive: true });
      await writeFile(join(sharedHooks, 'pre-commit'), '#!/bin/sh\nexit 0\n');
      await rm(join(source, '.git', 'hooks'), { recursive: true, force: true });
      await symlink(sharedHooks, join(source, '.git', 'hooks'), 'dir');
      gitIn(source, ['config', '--local', 'core.hooksPath', sharedHooks]);

      const copied = await copyWorkspace({
        sourceDir: source,
        targetDir: target,
        gitAvailable: true,
      });

      expect(copied).toMatchObject({ ok: true, gitMetadata: 'copied' });
      // No link below the copy resolves to the host paths above.
      expect(await symlinksUnder(join(target, '.git'))).toEqual([]);
      // The object database still arrives, so the child repository works.
      expect(existsSync(join(target, '.git', 'objects'))).toBe(true);
      expect(gitIn(target, ['rev-parse', '--is-inside-work-tree'])).toBe('true');
      expect(gitIn(target, ['status', '--porcelain'])).toBe('');
      // The absolute hooks path is gone, so no hook runs outside the copy.
      expect(() => gitIn(target, ['config', '--local', '--get', 'core.hooksPath'])).toThrow();
    }
  );

  it.skipIf(!HOST_HAS_GIT)('skips a .git pointer file and an escaping core.worktree', async () => {
    await writeFile(join(source, '.git'), 'gitdir: /elsewhere/repo/.git\n');
    const pointer = await copyWorkspace({
      sourceDir: source,
      targetDir: target,
      gitAvailable: true,
    });
    expect(pointer).toMatchObject({ ok: true, gitMetadata: 'skipped-pointer' });
    expect(existsSync(join(target, '.git'))).toBe(false);

    await rm(join(target), { recursive: true, force: true });
    await rm(join(source, '.git'), { force: true });
    gitIn(source, ['init', '-q']);
    gitIn(source, ['config', '--local', 'core.worktree', join(root, 'elsewhere')]);

    const worktree = await copyWorkspace({
      sourceDir: source,
      targetDir: target,
      gitAvailable: true,
    });
    expect(worktree).toMatchObject({ ok: true, gitMetadata: 'skipped-worktree' });
    expect(existsSync(join(target, '.git'))).toBe(false);
  });

  it('leaves the repository behind when the host has no git', async () => {
    await mkdir(join(source, '.git'), { recursive: true });
    await writeFile(join(source, '.git', 'HEAD'), 'ref: refs/heads/main\n');

    const copied = await copyWorkspace({
      sourceDir: source,
      targetDir: target,
      gitAvailable: false,
    });

    expect(copied).toMatchObject({ ok: true, gitMetadata: 'skipped-no-git' });
    expect(existsSync(join(target, '.git'))).toBe(false);
    expect(existsSync(join(target, 'README.md'))).toBe(true);
  });

  it.skipIf(!HOST_HAS_GIT)('writes the host gh credential helper into the copy', async () => {
    seedRepo();
    const copied = await copyWorkspace({
      sourceDir: source,
      targetDir: target,
      gitAvailable: true,
    });
    expect(copied).toMatchObject({ ok: true, gitMetadata: 'copied' });

    await expect(writeGitHubCredentialHelper({ targetDir: target })).resolves.toBe(true);
    expect(gitIn(target, ['config', '--local', '--get', 'credential.helper'])).toBe(
      '!gh auth git-credential'
    );

    // A failed write is a false result, never a throw.
    await expect(
      writeGitHubCredentialHelper({ targetDir: target, run: async () => result(1) })
    ).resolves.toBe(false);
  });

  it.skipIf(!HOST_HAS_GIT)(
    'replaces a helper that the parent repository already holds',
    async () => {
      seedRepo();
      // Two local values make a bare `git config` set fail, so the write must
      // replace every inherited helper instead of adding another one.
      gitIn(source, ['config', '--local', '--add', 'credential.helper', 'store']);
      gitIn(source, ['config', '--local', '--add', 'credential.helper', 'osxkeychain']);
      const copied = await copyWorkspace({
        sourceDir: source,
        targetDir: target,
        gitAvailable: true,
      });
      expect(copied).toMatchObject({ ok: true, gitMetadata: 'copied' });

      await expect(writeGitHubCredentialHelper({ targetDir: target })).resolves.toBe(true);
      expect(gitIn(target, ['config', '--local', '--get-all', 'credential.helper'])).toBe(
        '!gh auth git-credential'
      );
    }
  );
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
  it('removes the prefixed and legacy chatroom folders and leaves other chatrooms', async () => {
    const home = await mkdtemp(join(tmpdir(), 'workspace-home-'));
    const root = workspacesDir(home);
    const legacy = join(root, 'chatroom-1');
    const prefixed = join(root, 'project-chatroom-1');
    const other = join(root, 'project-chatroom-2');
    for (const dir of [legacy, prefixed, other]) {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'file.txt'), 'x\n');
    }

    await removeWorkspaceDir('chatroom-1', home);
    await expect(stat(legacy)).rejects.toBeTruthy();
    await expect(stat(prefixed)).rejects.toBeTruthy();
    expect(await readFile(join(other, 'file.txt'), 'utf8')).toBe('x\n');
    await expect(removeWorkspaceDir('chatroom-1', home)).resolves.toBeUndefined();
    await rm(home, { recursive: true, force: true });
  });

  it('treats a missing workspaces root as success', async () => {
    const home = await mkdtemp(join(tmpdir(), 'workspace-home-'));
    await expect(removeWorkspaceDir('chatroom-1', home)).resolves.toBeUndefined();
    await rm(home, { recursive: true, force: true });
  });

  it('refuses a key that could escape the workspaces directory', () => {
    expect(() => workspaceDirForChatroom('../escape', undefined)).toThrow('Invalid workspace key');
  });
});
