import { execFile } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import path from 'node:path';

export type ResolvedTools = {
  node: string | null;
  npm: string | null;
  chatroom: string | null;
  pathEnv: string;
};

export interface ToolResolver {
  resolve(): Promise<ResolvedTools>;
}

export type ToolResolverDeps = {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  loginShellPath?: () => Promise<string | null>;
};

const LOGIN_SHELL_TIMEOUT_MS = 3_000;
const PATH_MARKER_START = '__CHATROOM_PATH_START__';
const PATH_MARKER_END = '__CHATROOM_PATH_END__';
const POSIX_EXTRA_PATHS = ['/usr/local/bin', '/opt/homebrew/bin'] as const;

/** Reads PATH from an interactive login shell so GUI apps see the same tools as a terminal. */
function readLoginShellPath(env: NodeJS.ProcessEnv): Promise<string | null> {
  const shell = env.SHELL;
  if (shell === undefined || shell === '') return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(
      shell,
      ['-ilc', `printf "${PATH_MARKER_START}%s${PATH_MARKER_END}" "$PATH"`],
      { timeout: LOGIN_SHELL_TIMEOUT_MS, env },
      // fallow-ignore-next-line complexity
      (error, stdout) => {
        if (error !== null) {
          resolve(null);
          return;
        }
        const start = stdout.indexOf(PATH_MARKER_START);
        const end = stdout.indexOf(PATH_MARKER_END, start + PATH_MARKER_START.length);
        if (start === -1 || end === -1) {
          resolve(null);
          return;
        }
        const value = stdout.slice(start + PATH_MARKER_START.length, end).trim();
        resolve(value === '' ? null : value);
      }
    );
  });
}

// fallow-ignore-next-line complexity
function fallbackPath(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string {
  const base = env.PATH ?? '';
  if (platform === 'win32') return base;
  const entries = base.split(':').filter((entry) => entry !== '');
  for (const extra of POSIX_EXTRA_PATHS) {
    if (!entries.includes(extra)) entries.push(extra);
  }
  return entries.join(':');
}

function isExecutableFile(candidate: string): boolean {
  try {
    if (!statSync(candidate).isFile()) return false;
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function isFile(candidate: string): boolean {
  try {
    return statSync(candidate).isFile();
  } catch {
    return false;
  }
}

// fallow-ignore-next-line complexity
function findExecutable(name: string, pathEnv: string, platform: NodeJS.Platform): string | null {
  const separator = platform === 'win32' ? ';' : ':';
  const fileNames =
    platform === 'win32' ? [`${name}.cmd`, `${name}.exe`, `${name}.bat`, name] : [name];
  for (const dir of pathEnv.split(separator)) {
    if (dir === '') continue;
    for (const fileName of fileNames) {
      const candidate = path.join(dir, fileName);
      const found = platform === 'win32' ? isFile(candidate) : isExecutableFile(candidate);
      if (found) return candidate;
    }
  }
  return null;
}

/** Resolves node, npm and chatroom-cli on the login-shell PATH. Caches only PATH. */
// fallow-ignore-next-line complexity
export function createToolResolver(deps: ToolResolverDeps = {}): ToolResolver {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const loginReader =
    deps.loginShellPath ??
    (platform === 'win32' ? () => Promise.resolve(null) : () => readLoginShellPath(env));
  let pathEnvPromise: Promise<string> | null = null;

  const resolvePathEnv = (): Promise<string> => {
    if (pathEnvPromise === null) {
      pathEnvPromise = (async () => {
        let login: string | null = null;
        try {
          login = await loginReader();
        } catch {
          login = null;
        }
        if (login !== null && login.trim() !== '') return login.trim();
        return fallbackPath(platform, env);
      })();
    }
    return pathEnvPromise;
  };

  return {
    async resolve() {
      const pathEnv = await resolvePathEnv();
      return {
        node: findExecutable('node', pathEnv, platform),
        npm: findExecutable('npm', pathEnv, platform),
        chatroom: findExecutable('chatroom', pathEnv, platform),
        pathEnv,
      };
    },
  };
}
