/**
 * Copy one workspace into a per-chatroom directory.
 *
 * The copy is the isolation boundary: the machine mounts the destination only,
 * so work in the child can never change the parent directory. Git accelerates
 * the copy when the host has it and the source is a work tree; a plain
 * recursive copy of the working tree is the fallback and produces the same
 * files, including uncommitted and untracked ones.
 *
 * The plain path never copies `.git` or `node_modules`. The git path lists the
 * working tree with `ls-files --cached --others --exclude-standard`, so it also
 * never copies Git objects.
 */

import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';

import { workspaceDirForChatroom } from '../paths.js';

/** The two workspace-owned failure categories. */
export type WorkspaceCopyCause = 'workspace-missing' | 'workspace-copy-failed';

export type CopyResult =
  | { ok: true; strategy: 'git' | 'plain'; files: number }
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

/** One failure result. */
function failure(cause: WorkspaceCopyCause, detail: string): CopyResult {
  return { ok: false, cause, detail };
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

  try {
    await fs.rm(target, { recursive: true, force: true });
    await fs.mkdir(target, { recursive: true, mode: 0o700 });

    if (input.gitAvailable) {
      const inside = await run('git', ['-C', source, 'rev-parse', '--is-inside-work-tree']);
      if (inside.code === 0 && inside.stdout.trim() === 'true') {
        const listed = await run('git', [
          '-C',
          source,
          'ls-files',
          '-z',
          '--cached',
          '--others',
          '--exclude-standard',
        ]);
        if (listed.code === 0) {
          try {
            const files = listed.stdout.split('\0').filter((path) => path.length > 0);
            for (const relativePath of files) {
              await copyEntry(source, target, relativePath);
            }
            return { ok: true, strategy: 'git', files: files.length };
          } catch {
            // Fall through to the plain copy from a clean directory.
            await fs.rm(target, { recursive: true, force: true });
            await fs.mkdir(target, { recursive: true, mode: 0o700 });
          }
        }
      }
    }

    const files = await copyTree(source, target);
    return { ok: true, strategy: 'plain', files };
  } catch (error) {
    return failure('workspace-copy-failed', (error as Error).message);
  }
}

/** Remove one chatroom's copied workspace. A missing directory is not an error. */
export async function removeWorkspaceDir(
  chatroomId: string,
  homeDir?: string,
  convexUrl?: string
): Promise<void> {
  await fs.rm(workspaceDirForChatroom(chatroomId, homeDir, convexUrl), {
    recursive: true,
    force: true,
  });
}
