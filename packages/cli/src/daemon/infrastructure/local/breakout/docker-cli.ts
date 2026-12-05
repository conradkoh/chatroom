/**
 * DockerCli — the port every breakout Docker call goes through, plus its real adapter.
 *
 * The port exists so detection, the container runtime, the launcher and reconcile are unit-tested
 * against a fake instead of a running engine. The adapter never lets a call hang: `execFile` gets a
 * timeout and SIGKILL, and a timed-out call is reported as `timedOut`, never as an exit code.
 */

import { execFile, spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

/** Per-call timeouts (ms). Chosen so a hung engine fails fast but a pull can finish. */
export const DOCKER_TIMEOUT_MS = {
  info: 5_000,
  inspect: 10_000,
  ps: 10_000,
  start: 30_000,
  stop: 30_000,
  create: 30_000,
  pull: 3_600_000,
  volume: 60_000,
  /** One-shot `docker run --rm ...` helpers (chown, exec kill). */
  oneShot: 60_000,
} as const;

export interface DockerRunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** The docker binary could not be executed (ENOENT). */
  notFound: boolean;
}

export interface DockerCli {
  /** Resolved docker binary: PATH first, then the known install locations. Null = not installed. */
  binaryPath(): Promise<string | null>;
  run(
    args: readonly string[],
    opts: { timeoutMs: number; env?: NodeJS.ProcessEnv | undefined }
  ): Promise<DockerRunResult>;
  /** Long-lived `docker exec -i` client: piped stdio, never buffered. */
  spawnInteractive(
    args: readonly string[],
    opts: { env: NodeJS.ProcessEnv; signal?: AbortSignal | undefined }
  ): ChildProcessWithoutNullStreams;
}

/** Fallback install locations, probed after PATH. */
const FALLBACK_DIRS = [
  '/usr/local/bin',
  '/opt/homebrew/bin',
  '~/.orbstack/bin',
  '/Applications/Docker.app/Contents/Resources/bin',
];

/** The subset of an `execFile` failure the adapter reads. */
type ExecFailure = {
  code?: number | string | null | undefined;
  killed?: boolean | undefined;
  signal?: string | null | undefined;
};

/** Maps an `execFile` outcome onto the port's result. A timeout is never an exit code. */
// fallow-ignore-next-line complexity
function toRunResult(error: ExecFailure | null, stdout: string, stderr: string): DockerRunResult {
  if (!error) return { exitCode: 0, stdout, stderr, timedOut: false, notFound: false };
  if (error.code === 'ENOENT') {
    return { exitCode: null, stdout, stderr, timedOut: false, notFound: true };
  }
  return {
    exitCode: typeof error.code === 'number' ? error.code : null,
    stdout,
    stderr,
    timedOut: error.killed === true && error.signal === 'SIGKILL',
    notFound: false,
  };
}

async function firstExecutable(candidates: readonly string[]): Promise<string | null> {
  for (const candidate of candidates) {
    try {
      await fs.access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Not executable here; try the next candidate.
    }
  }
  return null;
}

// Adapter wiring: the branches are the Node error surface, covered by the port fakes.
// fallow-ignore-next-line complexity
export function createDockerCli(
  deps: {
    execFileImpl?: typeof execFile | undefined;
    spawnImpl?: typeof spawn | undefined;
    homedir?: (() => string) | undefined;
    env?: NodeJS.ProcessEnv | undefined;
  } = {}
): DockerCli {
  const execFileImpl = deps.execFileImpl ?? execFile;
  const spawnImpl = deps.spawnImpl ?? spawn;
  const home = deps.homedir ?? homedir;
  const env = deps.env ?? process.env;

  /** Only successful resolutions are cached; "not installed" is re-probed on every call. */
  let cachedPath: string | undefined;

  // fallow-ignore-next-line complexity
  const resolveBinary = async (): Promise<string | null> => {
    if (cachedPath) return cachedPath;
    const pathDirs = (env.PATH ?? '').split(delimiter).filter((dir) => dir.length > 0);
    const candidates = [
      ...pathDirs.map((dir) => join(dir, 'docker')),
      ...FALLBACK_DIRS.map((dir) => join(dir.replace(/^~/, home()), 'docker')),
    ];
    cachedPath = (await firstExecutable(candidates)) ?? undefined;
    return cachedPath ?? null;
  };

  const run: DockerCli['run'] = async (args, opts) => {
    const binary = (await resolveBinary()) ?? 'docker';
    return await new Promise<DockerRunResult>((resolvePromise) => {
      execFileImpl(
        binary,
        [...args],
        {
          timeout: opts.timeoutMs,
          killSignal: 'SIGKILL',
          maxBuffer: 10 * 1024 * 1024,
          encoding: 'utf8',
          env: opts.env ?? env,
        },
        (error, stdout, stderr) => {
          const result = toRunResult(error, String(stdout ?? ''), String(stderr ?? ''));
          // A missing binary invalidates the cached path: the next call probes again.
          if (result.notFound) cachedPath = undefined;
          resolvePromise(result);
        }
      );
    });
  };

  const spawnInteractive: DockerCli['spawnInteractive'] = (args, opts) => {
    // Synchronous by contract (the SDK spawn hook is synchronous). Every caller runs `docker.run`
    // first (`ensureRunning`), so the resolved path is already cached; 'docker' works via PATH too.
    const child = spawnImpl(cachedPath ?? 'docker', [...args], {
      env: opts.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    return child as ChildProcessWithoutNullStreams;
  };

  return { binaryPath: resolveBinary, run, spawnInteractive };
}
