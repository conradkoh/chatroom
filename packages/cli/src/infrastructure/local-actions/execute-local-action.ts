/**
 * Local Action Executor
 *
 * Shared module for executing local actions (open-vscode, open-finder, open-github-desktop, git operations).
 * Used by the daemon command loop to process Convex-relayed actions.
 */

import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';

import type { LocalActionType } from '@workspace/backend/config/localActions.js';

import { resolveLocalWebPort } from '../../daemon/entry/resolve-local-web-port.js';
import {
  discardFile as gitDiscardFile,
  discardAllChanges as gitDiscardAll,
  gitPull,
  gitPush,
  gitSync,
} from '../../daemon/infrastructure/git/index.js';

// ─── Types ────────────────────────────────────────────────────────────────────

/** Re-export from the canonical backend config definition. */
export type { LocalActionType };
/**
 * One local action to run, keyed by `action`.
 *
 * Only `reveal-in-finder` carries a `filePath`, and only `open-daemon-logs`
 * may carry a `chatroomId`. Invalid combinations fail to compile.
 */
export type LocalActionRequest =
  | { action: 'reveal-in-finder'; workingDir: string; filePath: string }
  | { action: 'open-daemon-logs'; workingDir: string; chatroomId?: string | undefined }
  | {
      action: Exclude<LocalActionType, 'reveal-in-finder' | 'open-daemon-logs'>;
      workingDir: string;
    };

/** Result of executing a local action. */
export type LocalActionResult =
  { success: true } | { success: true; message: string } | { success: false; error: string };

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Escape a filesystem path for safe use as a shell argument.
 * Wraps the path in double quotes and escapes any embedded double quotes.
 */
function escapeShellArg(arg: string): string {
  return `"${arg.replace(/"/g, '\\"')}"`;
}

/**
 * Resolve the platform-specific command used to locate an executable.
 * - POSIX: `which <name>`
 * - Windows: `where <name>`
 */
function resolveWhichCommand(name: string): string {
  return process.platform === 'win32' ? `where ${name}` : `which ${name}`;
}

/**
 * Check whether a CLI command is available on PATH.
 * Resolves to `true` if found, `false` otherwise.
 */
/**
 * Spawn options for daemon-safe fire-and-forget shell commands.
 * Detached + ignored stdio prevents EBADF when the daemon runs without valid inherited FDs.
 */
const DETACHED_SHELL_SPAWN_OPTIONS = {
  stdio: 'ignore' as const,
  detached: true,
  shell: true,
};

function isCliAvailable(cliName: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(resolveWhichCommand(cliName), [], DETACHED_SHELL_SPAWN_OPTIONS);
    child.on('error', () => resolve(false));
    child.on('close', (code) => resolve(code === 0));
    child.unref();
  });
}

/**
 * Fire-and-forget: execute a shell command and log errors without propagating.
 * Uses stdio: 'ignore' and detached: true to isolate from parent's file descriptors,
 * preventing EBADF errors when running in background daemon mode.
 */
function execFireAndForget(command: string, logTag: string): void {
  const child = spawn(command, [], DETACHED_SHELL_SPAWN_OPTIONS);
  child.on('error', (err) => {
    console.warn(`[${logTag}] spawn failed: ${err.message}`);
  });
  child.unref();
}

/**
 * Resolve the platform-specific command used to open a folder in the file explorer.
 */
function execFileFireAndForget(command: string, args: string[], logTag: string): void {
  const child = spawn(command, args, { stdio: 'ignore', detached: true });
  child.on('error', (err) => {
    console.warn(`[${logTag}] spawn failed: ${err.message}`);
  });
  child.unref();
}

/**
 * Platform command that reveals one absolute file path in the file manager.
 * Linux has no standard reveal command; it opens the containing folder.
 */
function resolveRevealCommand(
  platform: string,
  absoluteFilePath: string
): { command: string; args: string[] } {
  switch (platform) {
    case 'darwin':
      return { command: 'open', args: ['-R', absoluteFilePath] };
    case 'win32':
      return { command: 'explorer', args: ['/select,', absoluteFilePath] };
    default:
      return { command: 'xdg-open', args: [dirname(absoluteFilePath)] };
  }
}

/**
 * A reveal target must stay inside the working directory. The backend rejects
 * unsafe paths first; this guard keeps a payload that bypasses it from
 * revealing a file outside the workspace.
 */
function isSafeRevealFilePath(filePath: string): boolean {
  return !isAbsolute(filePath) && !filePath.split(/[\\/]/).includes('..');
}

// fallow-ignore-next-line complexity
async function revealInFinder(request: LocalActionRequest): Promise<LocalActionResult> {
  if (request.action !== 'reveal-in-finder') {
    return { success: false, error: 'File path is required for reveal-in-finder' };
  }
  const { workingDir, filePath } = request;
  if (!filePath) {
    return { success: false, error: 'File path is required for reveal-in-finder' };
  }
  if (!isSafeRevealFilePath(filePath)) {
    return { success: false, error: `Invalid file path: ${filePath}` };
  }
  const absoluteFilePath = join(workingDir, filePath);
  try {
    await access(absoluteFilePath);
  } catch {
    return { success: false, error: `File not found: ${absoluteFilePath}` };
  }
  const { command, args } = resolveRevealCommand(process.platform, absoluteFilePath);
  execFileFireAndForget(command, args, 'reveal-in-finder');
  return { success: true };
}

function resolveOpenCommand(platform: string): string {
  switch (platform) {
    case 'darwin':
      return 'open';
    case 'win32':
      return 'explorer';
    default:
      return 'xdg-open';
  }
}
function resolveOpenUrlCommand(platform: string): string {
  return platform === 'darwin' ? 'open' : platform === 'win32' ? 'start' : 'xdg-open';
}

// ─── Executor ─────────────────────────────────────────────────────────────────

async function openVscode(workingDir: string): Promise<LocalActionResult> {
  const available = await isCliAvailable('code');
  if (!available) {
    return {
      success: false,
      error:
        "VS Code CLI (code) not found. Install via: VS Code → Cmd+Shift+P → 'Shell Command: Install code in PATH'",
    };
  }
  execFireAndForget(`code ${escapeShellArg(workingDir)}`, 'open-vscode');
  return { success: true };
}

async function openFinder(workingDir: string): Promise<LocalActionResult> {
  const cmd = resolveOpenCommand(process.platform);
  execFireAndForget(`${cmd} ${escapeShellArg(workingDir)}`, 'open-finder');
  return { success: true };
}

async function openCursor(workingDir: string): Promise<LocalActionResult> {
  const available = await isCliAvailable('cursor');
  if (!available) {
    return {
      success: false,
      error:
        "Cursor CLI (cursor) not found. Install via: Cursor → Cmd+Shift+P → 'Shell Command: Install cursor in PATH'",
    };
  }
  execFireAndForget(`cursor ${escapeShellArg(workingDir)}`, 'open-cursor');
  return { success: true };
}

async function openGithubDesktop(workingDir: string): Promise<LocalActionResult> {
  const available = await isCliAvailable('github');
  if (!available) {
    return { success: false, error: 'GitHub Desktop CLI not found' };
  }
  execFireAndForget(`github ${escapeShellArg(workingDir)}`, 'open-github-desktop');
  return { success: true };
}
/** `?chatroomId=<id>` for the daemon UI, or an empty string. */
function daemonLogsQuery(chatroomId: string | undefined): string {
  return chatroomId ? `?${new URLSearchParams({ chatroomId }).toString()}` : '';
}

function openLocalWebUrl(url: string, logTag: string): LocalActionResult {
  execFireAndForget(`${resolveOpenUrlCommand(process.platform)} ${escapeShellArg(url)}`, logTag);
  return { success: true };
}

async function openDaemonLogs(request: LocalActionRequest): Promise<LocalActionResult> {
  const chatroomId = request.action === 'open-daemon-logs' ? request.chatroomId : undefined;
  const url = `http://127.0.0.1:${resolveLocalWebPort()}/${daemonLogsQuery(chatroomId)}`;
  return openLocalWebUrl(url, 'open-daemon-logs');
}

async function openAIGateway(): Promise<LocalActionResult> {
  const url = `http://127.0.0.1:${resolveLocalWebPort()}/?tab=ai-gateway`;
  return openLocalWebUrl(url, 'open-ai-gateway');
}

async function gitDiscardFileAction(workingDir: string): Promise<LocalActionResult> {
  const separatorIndex = workingDir.indexOf('::');
  if (separatorIndex === -1) {
    return {
      success: false,
      error: 'Invalid file path. Expected format: "/path/to/dir::/path/to/file"',
    };
  }
  const dir = workingDir.slice(0, separatorIndex);
  const filePath = workingDir.slice(separatorIndex + 2);
  const result = await gitDiscardFile(dir, filePath);
  if (result.status === 'error') {
    return { success: false, error: result.message };
  }
  return { success: true };
}

async function gitDiscardAllAction(workingDir: string): Promise<LocalActionResult> {
  const result = await gitDiscardAll(workingDir);
  if (result.status === 'error') {
    return { success: false, error: result.message };
  }
  return { success: true };
}

async function gitPullAction(workingDir: string): Promise<LocalActionResult> {
  const result = await gitPull(workingDir);
  if (result.status === 'error') {
    return { success: false, error: result.message };
  }
  return { success: true, message: result.message ?? 'Pull successful' };
}

async function gitPushAction(workingDir: string): Promise<LocalActionResult> {
  const result = await gitPush(workingDir);
  if (result.status === 'error') {
    return { success: false, error: result.message };
  }
  return { success: true, message: result.message ?? 'Push successful' };
}

async function gitSyncAction(workingDir: string): Promise<LocalActionResult> {
  const result = await gitSync(workingDir);
  if (result.status === 'error') {
    return { success: false, error: result.message };
  }
  return { success: true, message: result.message ?? 'Sync successful' };
}

/**
 * Execute a local action for the given working directory.
 *
 * Validates the directory exists, checks CLI availability where needed,
 * and fires the appropriate shell command.
 */
type LocalActionHandler = (request: LocalActionRequest) => Promise<LocalActionResult>;

const earlyActionHandlers: Partial<Record<LocalActionType, LocalActionHandler>> = {
  'open-daemon-logs': openDaemonLogs,
  'open-ai-gateway': openAIGateway,
};

const actionHandlers: Partial<Record<LocalActionType, LocalActionHandler>> = {
  'open-vscode': (request) => openVscode(request.workingDir),
  'open-finder': (request) => openFinder(request.workingDir),
  'open-cursor': (request) => openCursor(request.workingDir),
  'open-github-desktop': (request) => openGithubDesktop(request.workingDir),
  'git-discard-file': (request) => gitDiscardFileAction(request.workingDir),
  'git-discard-all': (request) => gitDiscardAllAction(request.workingDir),
  'git-pull': (request) => gitPullAction(request.workingDir),
  'git-push': (request) => gitPushAction(request.workingDir),
  'git-sync': (request) => gitSyncAction(request.workingDir),
  'reveal-in-finder': revealInFinder,
};

export async function executeLocalAction(request: LocalActionRequest): Promise<LocalActionResult> {
  const earlyHandler = earlyActionHandlers[request.action];
  if (earlyHandler) return earlyHandler(request);
  try {
    await access(request.workingDir);
  } catch {
    return { success: false, error: `Directory not found: ${request.workingDir}` };
  }

  const handler = actionHandlers[request.action];
  if (handler) return handler(request);

  return { success: false, error: `Unknown action: ${request.action}` };
}
