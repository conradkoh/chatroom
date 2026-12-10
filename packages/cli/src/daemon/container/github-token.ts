/**
 * Expose the mounted host GitHub token inside an ephemeral machine.
 *
 * The host delivers the token as a read-only file, never as an environment
 * value. The in-container daemon reads that file once and copies the value into
 * `GH_TOKEN` and `GITHUB_TOKEN` on its own process environment. Every child
 * process inherits both variables, so `gh` and `git` authenticate without an
 * interactive login.
 *
 * The value is never logged and never printed. A missing or unreadable file
 * becomes one warning with no value, and the machine keeps running.
 */

import { readFileSync } from 'node:fs';

import { CONTAINER_ENV } from '../ephemeral/paths.js';

interface GitHubTokenFileRead {
  token: string | null;
  warning?: string;
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed.length === 0 ? undefined : trimmed;
}

/**
 * Read the mounted token file. No path means the host had no token, which is
 * not a warning: create already reported it on the host.
 */
function readGitHubTokenFile(path: string | undefined): GitHubTokenFileRead {
  const target = nonEmpty(path);
  if (target === undefined) return { token: null };

  let value: string;
  try {
    value = readFileSync(target, 'utf8').trim();
  } catch {
    return {
      token: null,
      warning: 'The GitHub token file is unreadable. The machine runs without a GitHub token.',
    };
  }
  if (value.length === 0) {
    return {
      token: null,
      warning: 'The GitHub token file is empty. The machine runs without a GitHub token.',
    };
  }
  return { token: value };
}

/** Copy the token into the process environment so descendants inherit it. */
function exposeGitHubToken(token: string | null, env: NodeJS.ProcessEnv): boolean {
  if (token === null) return false;
  env['GH_TOKEN'] = token;
  env['GITHUB_TOKEN'] = token;
  return true;
}

/**
 * Read and expose the token in one step. Returns true when the environment now
 * carries a token. The default sinks write one warning and one presence line to
 * the container log. The presence line names both variables and no value.
 */
export function applyContainerGitHubToken(
  env: NodeJS.ProcessEnv = process.env,
  warn: (message: string) => void = (message) => console.error(`⚠️  ${message}`),
  info: (message: string) => void = (message) => console.log(message)
): boolean {
  const read = readGitHubTokenFile(env[CONTAINER_ENV.githubTokenFile]);
  if (read.warning !== undefined) warn(read.warning);
  if (!exposeGitHubToken(read.token, env)) return false;
  info('GitHub token loaded. Child processes inherit GH_TOKEN and GITHUB_TOKEN.');
  return true;
}
