/**
 * Process port that runs the bridge's Node sidecar fixture instead of Python.
 *
 * Both the harness-service test and the process-backed manager test drive the
 * real binding through this port, so the only substitution is the executable
 * tail of the argv contract: `python -I -B -u <sidecar.py> [--probe]` becomes
 * `node <fake-sidecar.mjs> [--probe]`.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import type { SpawnProcess } from '@workspace/antigravity-bridge';

const bridgeEntry = createRequire(import.meta.url).resolve('@workspace/antigravity-bridge');
/** Source entry sits in `src/`; the fixture is its sibling test directory. */
export const ANTIGRAVITY_FIXTURE_PATH = join(
  dirname(bridgeEntry),
  '..',
  'test',
  'fixtures',
  'fake-sidecar.mjs'
);

export interface AntigravitySpawnCall {
  command: string;
  args: string[];
  cwd: string | undefined;
  env: NodeJS.ProcessEnv;
}

export interface AntigravityFixtureSpawn {
  /** Pass as the service / bridge `spawn` port. */
  spawn: SpawnProcess;
  /** Every invocation, in order, with the argv and env the binding produced. */
  calls: AntigravitySpawnCall[];
  children: ChildProcess[];
  /**
   * Raw stderr lines the fixture printed, in arrival order. The harness only sees
   * the binding's sanitized copy through `onLogLine`, so tests that must observe a
   * session-start diagnostic read it here.
   */
  stderrLines: string[];
}

export function createAntigravityFixtureSpawn(): AntigravityFixtureSpawn {
  const calls: AntigravitySpawnCall[] = [];
  const children: ChildProcess[] = [];
  const stderrLines: string[] = [];
  const spawnPort = ((
    command: string,
    args: readonly string[],
    options?: Parameters<typeof spawn>[2]
  ): ChildProcess => {
    const argv = [...args];
    calls.push({
      command,
      args: argv,
      cwd: typeof options?.cwd === 'string' ? options.cwd : undefined,
      env: { ...(options?.env ?? {}) },
    });
    const child = spawn(
      process.execPath,
      argv.includes('--probe') ? [ANTIGRAVITY_FIXTURE_PATH, '--probe'] : [ANTIGRAVITY_FIXTURE_PATH],
      options ?? {}
    );
    children.push(child);
    let partial = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      partial += chunk.toString('utf8');
      for (;;) {
        const index = partial.indexOf('\n');
        if (index < 0) break;
        stderrLines.push(partial.slice(0, index));
        partial = partial.slice(index + 1);
      }
    });
    return child;
  }) as unknown as SpawnProcess;
  return { spawn: spawnPort, calls, children, stderrLines };
}

/**
 * The env the fixture needs plus the two variables the binding reads.
 * `undefined` values delete the key, so a test can remove GEMINI_API_KEY.
 */
export function antigravityFixtureEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CHATROOM_ANTIGRAVITY_PYTHON: process.execPath,
    GEMINI_API_KEY: 'test-gemini-key',
  };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

export function probeCalls(calls: readonly AntigravitySpawnCall[]): AntigravitySpawnCall[] {
  return calls.filter((call) => call.args.includes('--probe'));
}

export function sessionCalls(calls: readonly AntigravitySpawnCall[]): AntigravitySpawnCall[] {
  return calls.filter((call) => !call.args.includes('--probe'));
}

/** Bounded poller for event assertions; avoids fixed sleeps. */
export async function waitUntil(
  predicate: () => boolean,
  timeoutMs = 5000,
  label = 'condition'
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 10);
    });
  }
  throw new Error(`Timed out waiting for ${label}.`);
}
