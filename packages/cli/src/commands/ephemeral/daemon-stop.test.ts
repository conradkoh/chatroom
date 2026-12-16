import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { stopFleetDaemon } from './daemon-stop.js';
import { ensureFleetDir, pidPath, socketPath } from '../../daemon/ephemeral/paths.js';

describe('stopFleetDaemon', () => {
  let home: string;
  let exitSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'fleet-stop-'));
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('process.exit must not run inside the stop core');
    }) as never);
  });

  afterEach(async () => {
    exitSpy.mockRestore();
    await rm(home, { recursive: true, force: true });
  });

  it('signals and waits for a live daemon to exit, then reports it was running', async () => {
    const signal = vi.fn();
    const result = await stopFleetDaemon({
      homeDir: home,
      isAlive: () => true,
      signal,
      waitForExit: async () => true,
    });

    expect(signal.mock.calls).toEqual([['SIGTERM']]);
    expect(result).toEqual({ wasRunning: true });
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('skips the signal and file cleanup when a successor owns the child', async () => {
    await ensureFleetDir(home);
    await writeFile(pidPath(home), '1\n');
    await writeFile(socketPath(home), '');
    const signal = vi.fn();
    const waitForExit = vi.fn(async () => true);

    const result = await stopFleetDaemon({
      homeDir: home,
      isAlive: () => true,
      signal,
      waitForExit,
      hasSuccessor: () => true,
    });

    expect(signal).not.toHaveBeenCalled();
    expect(waitForExit).not.toHaveBeenCalled();
    expect(result).toEqual({ wasRunning: true });
    expect((await stat(pidPath(home))).isFile()).toBe(true);
    expect((await stat(socketPath(home))).isFile()).toBe(true);
  });

  it('does not signal SIGKILL after a successor appears while waiting for exit', async () => {
    let successor = false;
    const signal = vi.fn();

    const result = await stopFleetDaemon({
      homeDir: home,
      isAlive: () => true,
      signal,
      waitForExit: async () => {
        successor = true;
        return false;
      },
      hasSuccessor: () => successor,
    });

    expect(signal.mock.calls).toEqual([['SIGTERM']]);
    expect(result).toEqual({ wasRunning: true });
  });

  it('escalates to SIGKILL once when the daemon ignores SIGTERM', async () => {
    const signal = vi.fn();
    let attempts = 0;

    const result = await stopFleetDaemon({
      homeDir: home,
      isAlive: () => true,
      signal,
      exitTimeoutMs: 1,
      killTimeoutMs: 1,
      waitForExit: async () => {
        attempts += 1;
        return attempts > 1;
      },
    });

    expect(signal.mock.calls).toEqual([['SIGTERM'], ['SIGKILL']]);
    expect(result).toEqual({ wasRunning: true });
  });

  it('throws when the daemon is still alive after SIGKILL', async () => {
    await ensureFleetDir(home);
    await writeFile(pidPath(home), '1\n');
    const signal = vi.fn();

    await expect(
      stopFleetDaemon({
        homeDir: home,
        isAlive: () => true,
        signal,
        exitTimeoutMs: 1,
        killTimeoutMs: 1,
        waitForExit: async () => false,
      })
    ).rejects.toThrow('did not stop');
    expect(signal.mock.calls).toEqual([['SIGTERM'], ['SIGKILL']]);
  });

  it('cleans stale files and reports not running when the daemon is absent', async () => {
    await ensureFleetDir(home);
    await writeFile(pidPath(home), '1\n');
    await writeFile(socketPath(home), '');

    const result = await stopFleetDaemon({
      homeDir: home,
      isAlive: () => false,
    });

    expect(result).toEqual({ wasRunning: false });
    await expect(stat(pidPath(home))).rejects.toBeTruthy();
    await expect(stat(socketPath(home))).rejects.toBeTruthy();
  });
});
