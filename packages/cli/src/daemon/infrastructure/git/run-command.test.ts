import { EventEmitter } from 'node:events';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { runGit } from './run-command.js';

const mockSpawn = vi.fn();

vi.mock('node:child_process', () => ({
  spawn: (...args: unknown[]) => mockSpawn(...args),
}));

function mockSpawnSuccess(stdout: string, stderr = '') {
  mockSpawn.mockImplementationOnce(() => {
    const child = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter;
      stderr: EventEmitter;
      kill: ReturnType<typeof vi.fn>;
    };
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = vi.fn();
    queueMicrotask(() => {
      if (stdout) child.stdout.emit('data', Buffer.from(stdout));
      if (stderr) child.stderr.emit('data', Buffer.from(stderr));
      child.emit('close', 0);
    });
    return child;
  });
}

describe('runGit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('passes file paths as argv elements without shell interpolation', async () => {
    mockSpawnSuccess('');
    const filePath = 'src/foo;rm -rf /';

    await runGit(['checkout', '--', filePath], '/repo');

    expect(mockSpawn).toHaveBeenCalledWith(
      'git',
      ['checkout', '--', filePath],
      expect.objectContaining({ cwd: '/repo' })
    );
  });

  it('prepends no-optional-locks for read-only commands', async () => {
    mockSpawnSuccess('');
    await runGit(['status', '--porcelain'], '/readonly-repo', { readOnly: true });
    expect(mockSpawn).toHaveBeenCalledWith(
      'git',
      ['--no-optional-locks', 'status', '--porcelain'],
      expect.objectContaining({ cwd: '/readonly-repo' })
    );
  });

  it('kills the git child at the timeout and returns an error result', async () => {
    vi.useFakeTimers();
    try {
      const child = new EventEmitter() as EventEmitter & {
        stdout: EventEmitter;
        stderr: EventEmitter;
        kill: ReturnType<typeof vi.fn>;
      };
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = vi.fn();
      mockSpawn.mockImplementationOnce(() => child);

      const resultPromise = runGit(['pull'], '/timed-repo', { timeout: 60_000 });
      await vi.advanceTimersByTimeAsync(0);
      expect(mockSpawn).toHaveBeenCalledTimes(1);
      expect(child.kill).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(60_000);
      expect(child.kill).toHaveBeenCalledWith('SIGTERM');

      child.emit('close', null);
      const result = await resultPromise;
      expect('error' in result).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('serializes concurrent commands for the same repository', async () => {
    const closes: (() => void)[] = [];
    mockSpawn.mockImplementation((..._args: unknown[]) => {
      const child = new EventEmitter() as EventEmitter & {
        stdout: EventEmitter;
        stderr: EventEmitter;
        kill: ReturnType<typeof vi.fn>;
      };
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = vi.fn();
      closes.push(() => child.emit('close', 0));
      return child;
    });
    const first = runGit(['status'], '/queued-repo');
    const second = runGit(['log', '-1'], '/queued-repo');
    await Promise.resolve();
    expect(mockSpawn).toHaveBeenCalledTimes(1);
    closes.shift()!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mockSpawn).toHaveBeenCalledTimes(2);
    closes.shift()!();
    await Promise.all([first, second]);
  });
});
