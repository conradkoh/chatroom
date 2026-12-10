/**
 * Expose the mounted host GitHub token inside an ephemeral machine.
 *
 * The host delivers the token as a read-only file, never as an environment
 * value. The in-container daemon reads that file once the mount settles and
 * copies the value into `GH_TOKEN` and `GITHUB_TOKEN` on its own process
 * environment. Every child process inherits both variables, so `gh` and `git`
 * authenticate without an interactive login.
 *
 * The value is never logged and never printed. A missing, empty or unreadable
 * file becomes one warning with no value, and the machine keeps running.
 */

import { readFileSync } from 'node:fs';

import { MountNotReadyError, readWhenMountSettles } from './mount-read.js';
import type { MountRetryOptions } from './mount-read.js';
import { CONTAINER_ENV } from '../ephemeral/paths.js';

const UNREADABLE_WARNING =
  'The GitHub token file is unreadable. The machine runs without a GitHub token.';
const EMPTY_WARNING = 'The GitHub token file is empty. The machine runs without a GitHub token.';

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed.length === 0 ? undefined : trimmed;
}

/**
 * Read the mounted token file. Throws `MountNotReadyError` while a fresh mount
 * still looks empty or unreadable, so the caller can retry.
 */
function readTokenFile(path: string): string {
  let value: string;
  try {
    value = readFileSync(path, 'utf8').trim();
  } catch {
    throw new MountNotReadyError(UNREADABLE_WARNING);
  }
  if (value.length === 0) throw new MountNotReadyError(EMPTY_WARNING);
  return value;
}

export interface ApplyContainerGitHubTokenOptions {
  /** The environment to read from and write to. Defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** Receives one warning when the token is absent. The value never appears. */
  warn?: (message: string) => void;
  /** Receives the one presence line. The value never appears. */
  info?: (message: string) => void;
  /** Bounds the wait for a mount that still looks empty. */
  retry?: MountRetryOptions;
}

interface TokenSinks {
  env: NodeJS.ProcessEnv;
  warn: (message: string) => void;
  info: (message: string) => void;
}

function resolveSinks(options: ApplyContainerGitHubTokenOptions): TokenSinks {
  return {
    env: options.env ?? process.env,
    warn: options.warn ?? ((message: string) => console.error(`⚠️  ${message}`)),
    info: options.info ?? ((message: string) => console.log(message)),
  };
}

/** Read the token once the mount settles, or name the warning that applies. */
async function readTokenWhenSettled(
  path: string,
  retry: MountRetryOptions | undefined
): Promise<{ token: string } | { warning: string }> {
  try {
    return { token: await readWhenMountSettles(() => readTokenFile(path), retry) };
  } catch (error) {
    return { warning: error instanceof MountNotReadyError ? error.message : UNREADABLE_WARNING };
  }
}

/**
 * Read the mounted token and copy it into the process environment, so every
 * descendant inherits it. Resolves true when the environment now carries a
 * token. No path means the host had no token, which is not a warning: create
 * already reported it on the host.
 */
export async function applyContainerGitHubToken(
  options: ApplyContainerGitHubTokenOptions = {}
): Promise<boolean> {
  const { env, warn, info } = resolveSinks(options);

  const path = nonEmpty(env[CONTAINER_ENV.githubTokenFile]);
  if (path === undefined) return false;

  const read = await readTokenWhenSettled(path, options.retry);
  if ('warning' in read) {
    warn(read.warning);
    return false;
  }

  env['GH_TOKEN'] = read.token;
  env['GITHUB_TOKEN'] = read.token;
  info('GitHub token loaded. Child processes inherit GH_TOKEN and GITHUB_TOKEN.');
  return true;
}
