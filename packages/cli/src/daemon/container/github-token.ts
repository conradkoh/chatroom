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

/** A read is a token or, when the token is absent, an optional warning. */
type GitHubTokenFileRead = { token: string } | { token: null; warning?: string };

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

/**
 * Read the mounted token and copy it into the process environment, so every
 * descendant inherits it. Returns true when the environment now carries a token.
 * A failure is one warning with no value. The default sinks write that warning
 * and one presence line to the container log; the presence line never carries
 * the value.
 */
export function applyContainerGitHubToken(
  env: NodeJS.ProcessEnv = process.env,
  warn: (message: string) => void = (message) => console.error(`⚠️  ${message}`),
  info: (message: string) => void = (message) => console.log(message)
): boolean {
  const read = readGitHubTokenFile(env[CONTAINER_ENV.githubTokenFile]);
  if (read.token === null) {
    if (read.warning !== undefined) warn(read.warning);
    return false;
  }
  env['GH_TOKEN'] = read.token;
  env['GITHUB_TOKEN'] = read.token;
  info('GitHub token loaded. Child processes inherit GH_TOKEN and GITHUB_TOKEN.');
  return true;
}
