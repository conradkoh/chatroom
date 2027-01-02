import { describe, expect, it } from 'vitest';

import { createCommandRunner } from './command-runner';

describe('createCommandRunner', () => {
  it('runs a real process and returns its stdout and exit code', async () => {
    const runner = createCommandRunner();

    const result = await runner.run(process.execPath, ['--version'], {
      timeoutMs: 5_000,
      env: process.env,
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toMatch(/^v\d+/);
  });

  it('returns a non-zero exit code for a failing command', async () => {
    const runner = createCommandRunner();

    const result = await runner.run(process.execPath, ['-e', 'process.exit(3)'], {
      timeoutMs: 5_000,
      env: process.env,
    });

    expect(result.exitCode).toBe(3);
  });

  it('resolves a missing binary without throwing', async () => {
    const runner = createCommandRunner();

    const result = await runner.run('chatroom-missing-binary-for-test', [], {
      timeoutMs: 5_000,
      env: process.env,
    });

    expect(result.exitCode).toBeNull();
    expect(result.stdout).toBe('');
  });
});
