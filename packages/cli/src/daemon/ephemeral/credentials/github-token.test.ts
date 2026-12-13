import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readHostGitHubToken } from './github-token.js';
import type { HostCommandResult } from './github-token.js';

function result(overrides: Partial<HostCommandResult> = {}): HostCommandResult {
  return { exitCode: 0, stdout: '', timedOut: false, missing: false, ...overrides };
}

describe('host GitHub token', () => {
  it('returns the trimmed token from gh auth token', async () => {
    const read = await readHostGitHubToken({
      run: async () => result({ stdout: 'ghp_example-token\n' }),
    });
    expect(read).toEqual({ token: 'ghp_example-token' });
  });

  it('names a missing gh command without echoing any output', async () => {
    const read = await readHostGitHubToken({
      run: async () => result({ exitCode: null, missing: true }),
    });
    expect(read).toEqual({
      token: null,
      reason: 'the gh command is not installed',
      code: 'gh-missing',
    });
  });

  it('names an unauthenticated gh command without echoing its output', async () => {
    const read = await readHostGitHubToken({
      run: async () => result({ exitCode: 1 }),
    });
    expect(read).toEqual({
      token: null,
      reason: 'gh is not authenticated',
      code: 'gh-unauthenticated',
    });
  });

  it('names the deadline when the read is too slow', async () => {
    const read = await readHostGitHubToken({
      timeoutMs: 25,
      run: async () => result({ exitCode: null, timedOut: true }),
    });
    expect(read).toEqual({
      token: null,
      reason: 'gh auth token did not finish in 25 ms',
      code: 'gh-check-failed',
    });
  });

  it('rejects empty and malformed output without printing it', async () => {
    const empty = await readHostGitHubToken({ run: async () => result({ stdout: ' \n' }) });
    expect(empty).toEqual({
      token: null,
      reason: 'gh auth token printed no token',
      code: 'gh-check-failed',
    });

    const malformed = await readHostGitHubToken({
      run: async () => result({ stdout: 'two words\n' }),
    });
    expect(malformed).toEqual({
      token: null,
      reason: 'gh auth token printed an unexpected value',
      code: 'gh-check-failed',
    });
    expect(JSON.stringify(malformed)).not.toContain('two words');
  });

  it('turns a thrown runner into a named reason', async () => {
    const read = await readHostGitHubToken({
      run: async () => {
        throw new Error('spawn blew up');
      },
    });
    expect(read).toEqual({
      token: null,
      reason: 'the GitHub token read failed',
      code: 'gh-check-failed',
    });
  });
});

describe('host GitHub token command', () => {
  let binDir: string;

  beforeEach(async () => {
    binDir = await mkdtemp(join(tmpdir(), 'gh-bin-'));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(binDir, { recursive: true, force: true });
  });

  async function writeGh(script: string): Promise<void> {
    await writeFile(join(binDir, 'gh'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  }

  it('spawns without a shell and reads the token', async () => {
    await writeGh(`printf '%s\\n' 'ghp_from_script'`);
    vi.stubEnv('PATH', binDir);

    expect(await readHostGitHubToken()).toEqual({ token: 'ghp_from_script' });
  });

  it('reports a missing executable', async () => {
    vi.stubEnv('PATH', binDir);

    expect(await readHostGitHubToken()).toEqual({
      token: null,
      reason: 'the gh command is not installed',
      code: 'gh-missing',
    });
  });

  it('stops a command that exceeds the deadline', async () => {
    await writeGh('/bin/sleep 5');
    vi.stubEnv('PATH', binDir);

    expect(await readHostGitHubToken({ timeoutMs: 100 })).toEqual({
      token: null,
      reason: 'gh auth token did not finish in 100 ms',
      code: 'gh-check-failed',
    });
  });

  it('stops a command that ignores the deadline signal', async () => {
    const marker = join(binDir, 'exited');
    // Ignore SIGTERM, so only the SIGKILL escalation can end the command. The
    // trap writes a marker on a normal exit, which SIGKILL never allows. The
    // deadline allows time for the shell to install its traps first.
    await writeGh(
      [
        `trap 'printf exited > "${marker}"' EXIT`,
        'trap "" TERM',
        'i=0',
        'while [ "$i" -lt 50 ]; do /bin/sleep 0.1; i=$((i + 1)); done',
      ].join('\n')
    );
    vi.stubEnv('PATH', binDir);

    expect(await readHostGitHubToken({ timeoutMs: 500 })).toEqual({
      token: null,
      reason: 'gh auth token did not finish in 500 ms',
      code: 'gh-check-failed',
    });
    await expect(stat(marker)).rejects.toThrow();
  });
});
