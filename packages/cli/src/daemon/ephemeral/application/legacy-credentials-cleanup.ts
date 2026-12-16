/**
 * One-time startup cleanup for retired ephemeral machine credentials.
 *
 * The retired Docker fleet wrote one credential file per machine into a
 * `credentials/` directory under the scoped fleet root. Older installs used
 * `~/.chatroom/fleet`, and the legacy-root retirement renamed that root to
 * `~/.chatroom/fleet-retired-<timestamp>`. No current path reads those files.
 *
 * The cleanup removes only legacy credential files and the `credentials/`
 * directory when it becomes empty. Workspaces, outbox entries, state, logs,
 * unrelated files and other `~/.chatroom` data stay untouched. It is
 * idempotent, treats missing roots as a no-op, and warns without throwing so a
 * filesystem error never stops daemon startup.
 */

import type { Dirent } from 'node:fs';
import * as fs from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { fleetsRoot, legacyFleetDir } from '../paths.js';

const CREDENTIAL_FILE_SUFFIXES = ['.token', '.auth-token', '.github-token'] as const;
const RETIRED_FLEET_PREFIX = 'fleet-retired-';

export interface LegacyCredentialCleanupOptions {
  /** Alternate home directory. Defaults to the current user's home. */
  homeDir?: string;
  /** Diagnostic sink. Cleanup warnings also return in the result. */
  warn?: (message: string) => void;
}

export interface LegacyCredentialCleanupResult {
  removedFiles: string[];
  removedDirectories: string[];
  warnings: string[];
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isCredentialFileName(name: string): boolean {
  return CREDENTIAL_FILE_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

/** Read the names of direct subdirectories. Missing roots yield no names. */
async function listSubdirectories(
  path: string,
  reportWarning: (message: string) => void
): Promise<string[]> {
  try {
    const entries = await fs.readdir(path, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return [];
    reportWarning(`Cannot read ${path}: ${errorMessage(error)}`);
    return [];
  }
}

/** Remove credential files from one directory and remove the directory when empty. */
// fallow-ignore-next-line complexity
async function removeCredentialFilesFromDirectory(
  directory: string,
  result: LegacyCredentialCleanupResult,
  reportWarning: (message: string) => void
): Promise<void> {
  try {
    const stat = await fs.lstat(directory);
    if (!stat.isDirectory()) return;
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return;
    reportWarning(
      `Cannot inspect legacy credential directory ${directory}: ${errorMessage(error)}`
    );
    return;
  }

  let entries: Dirent[];
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    reportWarning(`Cannot read legacy credential directory ${directory}: ${errorMessage(error)}`);
    return;
  }

  for (const entry of entries) {
    if (!entry.isFile() && !entry.isSymbolicLink()) continue;
    if (!isCredentialFileName(entry.name)) continue;
    const filePath = join(directory, entry.name);
    try {
      await fs.rm(filePath, { force: true });
      result.removedFiles.push(filePath);
    } catch (error) {
      reportWarning(`Cannot remove legacy credential file ${filePath}: ${errorMessage(error)}`);
    }
  }

  try {
    await fs.rmdir(directory);
    result.removedDirectories.push(directory);
  } catch (error) {
    const code = errorCode(error);
    // Keep the directory when unrelated files remain inside it.
    if (code !== 'ENOENT' && code !== 'ENOTEMPTY' && code !== 'EEXIST') {
      reportWarning(
        `Cannot remove legacy credential directory ${directory}: ${errorMessage(error)}`
      );
    }
  }
}

/**
 * Remove legacy ephemeral credential files under every retired fleet root.
 * This function never throws. A missing root is a no-op.
 */
export async function cleanupLegacyEphemeralCredentials(
  options: LegacyCredentialCleanupOptions = {}
): Promise<LegacyCredentialCleanupResult> {
  const homeDir = options.homeDir ?? homedir();
  const result: LegacyCredentialCleanupResult = {
    removedFiles: [],
    removedDirectories: [],
    warnings: [],
  };
  const reportWarning = (message: string): void => {
    result.warnings.push(message);
    options.warn?.(message);
  };

  try {
    const chatroomRoot = join(homeDir, '.chatroom');
    const directoryScopes = await listSubdirectories(fleetsRoot(homeDir), reportWarning);
    const credentialDirectories = directoryScopes.map((scope) =>
      join(fleetsRoot(homeDir), scope, 'credentials')
    );
    credentialDirectories.push(join(legacyFleetDir(homeDir), 'credentials'));

    const retiredRoots = (await listSubdirectories(chatroomRoot, reportWarning)).filter((name) =>
      name.startsWith(RETIRED_FLEET_PREFIX)
    );
    for (const root of retiredRoots) {
      credentialDirectories.push(join(chatroomRoot, root, 'credentials'));
    }

    for (const directory of credentialDirectories) {
      await removeCredentialFilesFromDirectory(directory, result, reportWarning);
    }
  } catch (error) {
    reportWarning(`Legacy credential cleanup failed: ${errorMessage(error)}`);
  }

  return result;
}
