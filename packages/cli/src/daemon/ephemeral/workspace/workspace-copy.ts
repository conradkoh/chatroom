/**
 * Copy one workspace into a per-chatroom directory.
 *
 * The copy is the isolation boundary: the source machine's daemon runs the
 * child agents in the copied folder only, so work in the child can never change
 * the parent directory. Git accelerates the copy when the host has it and the
 * source is a work tree; a plain recursive copy of the working tree is the
 * fallback and produces the same files, including uncommitted and untracked
 * ones.
 *
 * Both strategies copy the working tree only. After either one, the source
 * repository's `.git` directory is copied once, so the child has the parent's
 * remotes, refs and index. Guards keep the child away from the parent
 * repository: a `.git` file or symlink, an escaping `core.worktree` value and a
 * host without `git` all leave the copy without Git metadata.
 *
 * The two strategies exclude different files. The git path copies only the
 * listed work-tree entries, so ignored files, `node_modules` and build output
 * stay behind. The plain path copies every file except `.git` and
 * `node_modules`, so an ignored file travels on that path.
 */

import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { assertWorkspaceKey, isWorkspaceKeyForChatroom, workspacesDir } from '../paths.js';

/** The two workspace-owned failure categories. */
export type WorkspaceCopyCause = 'workspace-missing' | 'workspace-copy-failed';

/** What happened to the source repository's `.git` directory. */
export type GitMetadataOutcome =
  'copied' | 'absent' | 'skipped-no-git' | 'skipped-pointer' | 'skipped-worktree';

export type CopyResult =
  | {
      ok: true;
      strategy: 'git' | 'plain';
      files: number;
      gitMetadata: GitMetadataOutcome;
      /** The selected source directory inside the copied workspace. */
      workingDir: string;
      /** Host diagnostics about a repository entry that could not travel as-is. */
      notices: string[];
    }
  | { ok: false; cause: WorkspaceCopyCause; detail: string };

export interface RunCommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type WorkspaceCommand = (
  command: string,
  args: string[],
  cwd?: string
) => Promise<RunCommandResult>;

export interface CopyWorkspaceInput {
  sourceDir: string;
  targetDir: string;
  gitAvailable: boolean;
  /** Injectable command runner for tests. Defaults to `execFile`. */
  run?: WorkspaceCommand;
}

/** Directories the plain copy never descends into. */
const SKIPPED_DIRECTORIES = new Set(['.git', 'node_modules']);

/**
 * Entries inside `.git` that describe a parent process or another object store.
 * `alternates` lives at `objects/info/alternates` and points at another
 * repository's objects; `worktrees` holds linked-worktree admin data with
 * absolute paths.
 */
const SKIPPED_GIT_ENTRIES = new Set([
  'index.lock',
  'gc.pid',
  'shallow.lock',
  'alternates',
  'worktrees',
]);

/** The exit code of one finished command. */
function commandCode(error: unknown): number {
  if (error === null) return 0;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'number' ? code : 1;
}

/** One bounded shell command. */
function defaultCommand(command: string, args: string[], cwd?: string): Promise<RunCommandResult> {
  return new Promise((resolvePromise) => {
    execFile(
      command,
      args,
      { cwd, timeout: 120_000, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        resolvePromise({
          code: commandCode(error),
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
        });
      }
    );
  });
}

/** True when `git` answers on the host. */
export async function detectGitAvailable(run: WorkspaceCommand = defaultCommand): Promise<boolean> {
  try {
    return (await run('git', ['--version'])).code === 0;
  } catch {
    return false;
  }
}

/** Copy one file, directory or symlink, preserving its mode. */
async function copyEntry(
  sourceRoot: string,
  targetRoot: string,
  relativePath: string
): Promise<void> {
  const source = join(sourceRoot, relativePath);
  const target = join(targetRoot, relativePath);
  const stat = await fs.lstat(source).catch(() => null);
  // A tracked file deleted in the work tree is not copied.
  if (stat === null) return;
  if (stat.isDirectory()) {
    await fs.mkdir(target, { recursive: true });
    return;
  }
  await fs.mkdir(dirname(target), { recursive: true });
  if (stat.isSymbolicLink()) {
    const link = await fs.readlink(source);
    await fs.rm(target, { force: true }).catch(() => undefined);
    await fs.symlink(link, target);
    return;
  }
  await fs.copyFile(source, target);
  await fs.chmod(target, stat.mode & 0o777);
}

/** Recursively copy the working tree, skipping Git objects and dependencies. */
async function copyTree(sourceRoot: string, targetRoot: string): Promise<number> {
  let files = 0;
  // fallow-ignore-next-line complexity
  async function walk(relativeDir: string): Promise<void> {
    const entries = await fs.readdir(join(sourceRoot, relativeDir), { withFileTypes: true });
    for (const entry of entries) {
      if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
      const relativePath = relativeDir.length === 0 ? entry.name : join(relativeDir, entry.name);
      if (entry.isDirectory()) {
        await fs.mkdir(join(targetRoot, relativePath), { recursive: true });
        await walk(relativePath);
        continue;
      }
      await copyEntry(sourceRoot, targetRoot, relativePath);
      files += 1;
    }
  }
  await walk('');
  return files;
}

/** True when the two directories are the same or one contains the other. */
function directoriesOverlap(source: string, target: string): boolean {
  return (
    source === target ||
    source.startsWith(`${target}${sep}`) ||
    target.startsWith(`${source}${sep}`)
  );
}

/**
 * Copy the working tree through `git ls-files`, so tracked, modified and
 * untracked files travel without the dependencies or ignored files. Returns the
 * number of listed paths, or null when git cannot list this source.
 */
// fallow-ignore-next-line complexity
async function copyGitTrackedFiles(input: {
  sourceDir: string;
  targetDir: string;
  run: WorkspaceCommand;
}): Promise<number | null> {
  const inside = await input.run('git', [
    '-C',
    input.sourceDir,
    'rev-parse',
    '--is-inside-work-tree',
  ]);
  if (inside.code !== 0 || inside.stdout.trim() !== 'true') return null;
  const listed = await input.run('git', [
    '-C',
    input.sourceDir,
    'ls-files',
    '-z',
    '--cached',
    '--others',
    '--exclude-standard',
  ]);
  if (listed.code !== 0) return null;
  const paths = listed.stdout.split('\0').filter((path) => path.length > 0);
  for (const relativePath of paths) {
    await copyEntry(input.sourceDir, input.targetDir, relativePath);
  }
  return paths.length;
}

/** One failure result. */
function failure(cause: WorkspaceCopyCause, detail: string): CopyResult {
  return { ok: false, cause, detail };
}

/** True when `candidate` is the root or sits below it. */
function isPathInside(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(`${root}${sep}`);
}

/** Record one host diagnostic once. */
function recordNotice(notices: string[], notice: string): void {
  if (!notices.includes(notice)) notices.push(notice);
}

/**
 * Resolve the content behind one `.git` link. A broken link returns null, so
 * the copy leaves it out.
 */
async function resolveGitLink(sourcePath: string, notices: string[]): Promise<string | null> {
  try {
    const resolved = await fs.realpath(sourcePath);
    recordNotice(
      notices,
      `The copied repository replaced a symbolic link with its content: ${basename(sourcePath)}.`
    );
    return resolved;
  } catch {
    recordNotice(
      notices,
      `The copied repository left out a broken symbolic link: ${basename(sourcePath)}.`
    );
    return null;
  }
}

/** Copy one `.git` directory. A directory already visited is skipped. */
async function copyGitDirectory(input: {
  sourcePath: string;
  targetPath: string;
  mode: number;
  visited: Set<string>;
  notices: string[];
}): Promise<void> {
  if (input.visited.has(input.sourcePath)) return;
  input.visited.add(input.sourcePath);
  await fs.mkdir(input.targetPath, { recursive: true, mode: input.mode });
  for (const name of await fs.readdir(input.sourcePath)) {
    if (SKIPPED_GIT_ENTRIES.has(name)) continue;
    await copyGitEntry({
      sourcePath: join(input.sourcePath, name),
      targetPath: join(input.targetPath, name),
      visited: input.visited,
      notices: input.notices,
    });
  }
}

/** Copy one `.git` file and preserve its mode. */
async function copyGitFile(sourcePath: string, targetPath: string, mode: number): Promise<void> {
  await fs.mkdir(dirname(targetPath), { recursive: true });
  await fs.copyFile(sourcePath, targetPath);
  await fs.chmod(targetPath, mode & 0o777);
}

/** Copy the content behind one `.git` link, or leave a broken link out. */
async function copyGitLink(input: {
  sourcePath: string;
  targetPath: string;
  visited: Set<string>;
  notices: string[];
}): Promise<void> {
  const resolved = await resolveGitLink(input.sourcePath, input.notices);
  if (resolved === null) return;
  await copyGitEntry({ ...input, sourcePath: resolved });
}

/**
 * Copy one `.git` entry without recreating a symbolic link.
 *
 * A copied link would resolve against the target, so a link to a host path
 * outside the copy would give the child a pointer out of its isolation
 * boundary. This copy therefore writes the resolved content in place. A broken
 * link is left out. A resolved directory already visited is skipped, so a link
 * back to an ancestor cannot loop.
 */
async function copyGitEntry(input: {
  sourcePath: string;
  targetPath: string;
  visited: Set<string>;
  notices: string[];
}): Promise<void> {
  const stat = await fs.lstat(input.sourcePath).catch(() => null);
  if (stat === null) return;
  if (stat.isSymbolicLink()) {
    await copyGitLink(input);
    return;
  }
  if (stat.isDirectory()) {
    await copyGitDirectory({ ...input, mode: stat.mode & 0o777 });
    return;
  }
  await copyGitFile(input.sourcePath, input.targetPath, stat.mode);
}

/** True when a hooks path value names a directory outside the copy. */
function hooksPathEscapes(targetDir: string, value: string): boolean {
  return value.startsWith('~') || !isPathInside(targetDir, resolve(targetDir, value));
}

/**
 * Drop a copied `core.hooksPath` that would run a hook outside the copy. An
 * absolute or home-relative value names a host directory, so `git` in the child
 * could execute a hook the child does not own. A value inside the copy stays.
 */
async function removeEscapingHooksPath(input: {
  targetDir: string;
  run: WorkspaceCommand;
  notices: string[];
}): Promise<void> {
  const read = await input.run('git', [
    '-C',
    input.targetDir,
    'config',
    '--local',
    '--get',
    'core.hooksPath',
  ]);
  const value = read.stdout.trim();
  if (read.code !== 0 || value.length === 0) return;
  if (!hooksPathEscapes(input.targetDir, value)) return;
  await input.run('git', [
    '-C',
    input.targetDir,
    'config',
    '--local',
    '--unset-all',
    'core.hooksPath',
  ]);
  recordNotice(
    input.notices,
    'The copied repository dropped a core.hooksPath setting that pointed outside it.'
  );
}

/**
 * Copy the source repository's metadata into the copy, or explain why not.
 *
 * Each guard protects the isolation promise. A `.git` file or symlink names a
 * git directory outside this work tree, so the child would operate on the
 * parent. A `core.worktree` value moves the work tree outside `.git`, so the
 * child could write into the parent. A host without `git` cannot answer the
 * probe and cannot run git work, so the metadata stays behind. The copy holds
 * no symbolic link and no absolute hooks path, so no entry points outside it.
 */
// fallow-ignore-next-line complexity
async function copyGitMetadata(input: {
  sourceDir: string;
  targetDir: string;
  gitAvailable: boolean;
  run: WorkspaceCommand;
  notices: string[];
}): Promise<GitMetadataOutcome> {
  const gitDir = join(input.sourceDir, '.git');
  const stat = await fs.lstat(gitDir).catch(() => null);
  if (stat === null) return 'absent';
  if (!stat.isDirectory()) return 'skipped-pointer';
  if (!input.gitAvailable) return 'skipped-no-git';

  const worktree = await input.run('git', [
    '-C',
    input.sourceDir,
    'config',
    '--local',
    '--get',
    'core.worktree',
  ]);
  if (worktree.code === 0 && worktree.stdout.trim().length > 0) return 'skipped-worktree';

  const targetGitDir = join(input.targetDir, '.git');
  await copyGitEntry({
    sourcePath: gitDir,
    targetPath: targetGitDir,
    visited: new Set<string>(),
    notices: input.notices,
  });
  await materializeAlternateObjects({
    sourceGitDir: gitDir,
    targetGitDir,
    targetDir: input.targetDir,
    run: input.run,
  });
  await removeEscapingHooksPath({
    targetDir: input.targetDir,
    run: input.run,
    notices: input.notices,
  });
  return 'copied';
}

/** Copy objects borrowed from another repository into this copy, then drop the link. */
// fallow-ignore-next-line complexity
async function materializeAlternateObjects(input: {
  sourceGitDir: string;
  targetGitDir: string;
  targetDir: string;
  run: WorkspaceCommand;
}): Promise<void> {
  const sourceAlternates = join(input.sourceGitDir, 'objects', 'info', 'alternates');
  const alternateText = await fs.readFile(sourceAlternates, 'utf8').catch(() => null);
  if (alternateText === null) return;

  const sourceObjects = join(input.sourceGitDir, 'objects');
  const alternatePaths = alternateText
    .split(/\r?\n/)
    .filter((path) => path.length > 0)
    .map((path) => (isAbsolute(path) ? path : resolve(sourceObjects, path)));
  if (alternatePaths.length === 0) return;

  const targetAlternates = join(input.targetGitDir, 'objects', 'info', 'alternates');
  await fs.mkdir(dirname(targetAlternates), { recursive: true });
  await fs.writeFile(targetAlternates, `${alternatePaths.join('\n')}\n`);
  try {
    const packed = await input.run('git', ['-C', input.targetDir, 'repack', '-a', '-d']);
    if (packed.code !== 0) {
      throw new Error(packed.stderr.trim() || 'Could not copy borrowed Git objects');
    }
  } finally {
    await fs.rm(targetAlternates, { force: true });
  }
}

/**
 * Name the host GitHub CLI as the copy's HTTPS credential helper. Git asks `gh`
 * for a credential when a remote requires one, so no token value enters an
 * agent environment. `--replace-all` drops a helper that the parent `.git`
 * config already holds, because a bare set fails when that key has more than
 * one value. Returns false when the setting could not be written.
 */
export async function writeGitHubCredentialHelper(input: {
  targetDir: string;
  run?: WorkspaceCommand;
}): Promise<boolean> {
  const run = input.run ?? defaultCommand;
  const written = await run('git', [
    '-C',
    input.targetDir,
    'config',
    '--local',
    '--replace-all',
    'credential.helper',
    '!gh auth git-credential',
  ]);
  return written.code === 0;
}

/**
 * Copy `sourceDir` to `targetDir`. The target is replaced, never appended, so
 * a retry starts from a clean directory.
 */
// fallow-ignore-next-line complexity
export async function copyWorkspace(input: CopyWorkspaceInput): Promise<CopyResult> {
  const source = resolve(input.sourceDir);
  const target = resolve(input.targetDir);
  const run = input.run ?? defaultCommand;

  let sourceStat: Awaited<ReturnType<typeof fs.stat>>;
  try {
    sourceStat = await fs.stat(source);
  } catch {
    return failure('workspace-missing', `The workspace source is missing: ${source}`);
  }
  if (!sourceStat.isDirectory()) {
    return failure('workspace-missing', `The workspace source is not a directory: ${source}`);
  }
  if (directoriesOverlap(source, target)) {
    return failure('workspace-copy-failed', 'The copy destination overlaps its source');
  }

  let copySource = source;
  let selectedRelativePath = '.';
  if (input.gitAvailable) {
    const root = await run('git', ['-C', source, 'rev-parse', '--show-toplevel']).catch(() => null);
    if (root?.code === 0 && root.stdout.trim().length > 0) {
      const repositoryRoot = await fs.realpath(resolve(root.stdout.trim())).catch(() => null);
      const sourceRealPath = await fs.realpath(source).catch(() => null);
      if (repositoryRoot !== null && sourceRealPath !== null) {
        if (isPathInside(repositoryRoot, sourceRealPath)) {
          copySource = repositoryRoot;
          selectedRelativePath = relative(repositoryRoot, sourceRealPath) || '.';
        }
      }
    }
  }
  if (directoriesOverlap(copySource, target)) {
    return failure('workspace-copy-failed', 'The copy destination overlaps its source');
  }

  try {
    await fs.rm(target, { recursive: true, force: true });
    await fs.mkdir(target, { recursive: true, mode: 0o700 });

    let strategy: 'git' | 'plain' = 'plain';
    let files = 0;
    if (input.gitAvailable) {
      try {
        const listed = await copyGitTrackedFiles({ sourceDir: copySource, targetDir: target, run });
        if (listed !== null) {
          strategy = 'git';
          files = listed;
        }
      } catch {
        // Fall through to the plain copy from a clean directory.
        await fs.rm(target, { recursive: true, force: true });
        await fs.mkdir(target, { recursive: true, mode: 0o700 });
      }
    }

    if (strategy === 'plain') files = await copyTree(copySource, target);

    const notices: string[] = [];
    const gitMetadata = await copyGitMetadata({
      sourceDir: copySource,
      targetDir: target,
      gitAvailable: input.gitAvailable,
      run,
      notices,
    });
    return {
      ok: true,
      strategy,
      files,
      gitMetadata,
      workingDir: resolve(target, selectedRelativePath),
      notices,
    };
  } catch (error) {
    return failure('workspace-copy-failed', (error as Error).message);
  }
}

/** Remove every copied workspace folder for one chatroom. A missing root is not an error. */
export async function removeWorkspaceDir(
  chatroomId: string,
  homeDir?: string,
  convexUrl?: string
): Promise<void> {
  assertWorkspaceKey(chatroomId);
  const root = workspacesDir(homeDir, convexUrl);
  let entries: string[];
  try {
    entries = await fs.readdir(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  const matches = entries.filter((name) => isWorkspaceKeyForChatroom(name, chatroomId));
  await Promise.all(
    matches.map((name) => fs.rm(join(root, name), { recursive: true, force: true }))
  );
}
