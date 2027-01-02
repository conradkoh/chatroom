import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  acquireLockWithRetry,
  getPidFilePath,
  isDaemonRunning,
  peekDaemonRunning,
  releaseLock,
} from './pid.js';
import { getConvexUrl } from '../../infrastructure/convex/client.js';

const USER_DIR_ENV = ['HO', 'ME'].join('');

vi.mock('../../infrastructure/convex/client.js', () => ({
  getConvexUrl: vi.fn().mockReturnValue('https://chatroom-cloud.duskfare.com'),
}));

/** Synthetic PIDs. The injected probe answers liveness, so no real process is read. */
const LEFTOVER_PID = 4_001;
const SCANNED_PID = 4_002;

describe('pid lock', () => {
  let home: string;
  let chatroomDir: string;
  let pidPath: string;
  let errorSpy: { mockRestore: () => void };

  beforeEach(() => {
    vi.mocked(getConvexUrl).mockReturnValue('https://chatroom-cloud.duskfare.com');
    home = mkdtempSync(join(tmpdir(), 'chatroom-pid-'));
    vi.stubEnv(USER_DIR_ENV, home);
    chatroomDir = join(home, '.chatroom');
    if (!existsSync(chatroomDir)) {
      mkdirSync(chatroomDir, { recursive: true, mode: 0o700 });
    }
    pidPath = getPidFilePath();
    if (existsSync(pidPath)) {
      unlinkSync(pidPath);
    }
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {}) as {
      mockRestore: () => void;
    };
  });

  afterEach(() => {
    if (existsSync(pidPath)) {
      unlinkSync(pidPath);
    }
    errorSpy.mockRestore();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it('acquires lock when no PID file exists', async () => {
    const acquired = await acquireLockWithRetry({
      intervalMs: 1,
      maxWaitMs: 10,
      sleep: async () => {},
      listMatchingDaemonPids: () => [],
    });
    expect(acquired).toBe(true);
    expect(readFileSync(pidPath, 'utf-8').split('\n')[0]).toBe(String(process.pid));
  });

  it('reports running when current process holds the lock', async () => {
    writeFileSync(pidPath, String(process.pid), 'utf-8');

    expect(isDaemonRunning()).toEqual({ running: true, pid: process.pid });

    const acquired = await acquireLockWithRetry({
      intervalMs: 1,
      maxWaitMs: 5,
      sleep: async () => {},
      listMatchingDaemonPids: () => [],
    });
    expect(acquired).toBe(false);
    expect(errorSpy).toHaveBeenCalledWith(
      `⏳ Waiting for previous daemon to shut down for https://chatroom-cloud.duskfare.com (PID: ${process.pid})...`
    );
    expect(errorSpy).toHaveBeenCalledWith(
      `❌ Daemon already running for https://chatroom-cloud.duskfare.com (PID: ${process.pid})`
    );
  });

  it('stops a leftover PID-file daemon then acquires the lock', async () => {
    const leftoverPid = LEFTOVER_PID;
    writeFileSync(pidPath, String(leftoverPid), 'utf-8');

    const live = new Set([leftoverPid]);
    const signals: (NodeJS.Signals | 0)[] = [];

    const acquired = await acquireLockWithRetry({
      intervalMs: 10,
      maxWaitMs: 100,
      sleep: async () => {},
      listMatchingDaemonPids: () => [],
      isRunning: (pid) => live.has(pid),
      signal: (pid, signal) => {
        signals.push(signal);
        if (pid === leftoverPid && (signal === 'SIGTERM' || signal === 'SIGKILL')) {
          live.delete(pid);
        }
      },
    });

    expect(acquired).toBe(true);
    expect(signals).toContain('SIGTERM');
    expect(errorSpy).toHaveBeenCalledWith(`Stopping previous daemon (PID: ${leftoverPid})...`);
    expect(errorSpy).not.toHaveBeenCalledWith(expect.stringContaining('❌ Daemon already running'));
    expect(readFileSync(pidPath, 'utf-8').split('\n')[0]).toBe(String(process.pid));
  });

  it('fails once after max wait when lock remains held', async () => {
    writeFileSync(pidPath, String(process.pid), 'utf-8');

    const acquired = await acquireLockWithRetry({
      intervalMs: 1,
      maxWaitMs: 5,
      sleep: async () => {},
      listMatchingDaemonPids: () => [],
    });

    expect(acquired).toBe(false);
    expect(errorSpy).toHaveBeenCalledWith(
      `⏳ Waiting for previous daemon to shut down for https://chatroom-cloud.duskfare.com (PID: ${process.pid})...`
    );
    expect(errorSpy).toHaveBeenCalledWith(
      `❌ Daemon already running for https://chatroom-cloud.duskfare.com (PID: ${process.pid})`
    );
  });

  it('releaseLock removes the PID file', () => {
    writeFileSync(pidPath, String(process.pid), 'utf-8');
    releaseLock();
    expect(existsSync(pidPath)).toBe(false);
  });

  it('peekDaemonRunning reports a live record without removing it', () => {
    writeFileSync(pidPath, String(process.pid), 'utf-8');
    expect(peekDaemonRunning()).toEqual({ running: true, pid: process.pid });
    expect(existsSync(pidPath)).toBe(true);
  });

  it('peekDaemonRunning leaves a stale PID file on disk', () => {
    const stalePid = LEFTOVER_PID;
    writeFileSync(pidPath, String(stalePid), 'utf-8');

    expect(peekDaemonRunning(() => false)).toEqual({ running: false, pid: null });
    expect(existsSync(pidPath)).toBe(true);
    expect(readFileSync(pidPath, 'utf-8').split('\n')[0]).toBe(String(stalePid));
  });

  it('replaces leftover daemons for this Convex URL before taking the lock', async () => {
    const leftoverPid = LEFTOVER_PID;
    const scannedPid = SCANNED_PID;
    writeFileSync(pidPath, String(leftoverPid), 'utf-8');

    const live = new Set([leftoverPid, scannedPid]);
    const signals: { pid: number; signal: NodeJS.Signals | 0 }[] = [];

    const acquired = await acquireLockWithRetry({
      intervalMs: 1,
      maxWaitMs: 50,
      sleep: async () => {},
      listMatchingDaemonPids: () => [scannedPid],
      isRunning: (pid) => live.has(pid),
      signal: (pid, signal) => {
        signals.push({ pid, signal });
        if (signal === 'SIGTERM' || signal === 'SIGKILL') live.delete(pid);
      },
    });

    expect(acquired).toBe(true);
    expect(signals).toEqual(
      expect.arrayContaining([
        { pid: leftoverPid, signal: 'SIGTERM' },
        { pid: scannedPid, signal: 'SIGTERM' },
      ])
    );
    expect(readFileSync(pidPath, 'utf-8').split('\n')[0]).toBe(String(process.pid));
    expect(errorSpy).toHaveBeenCalledWith(`Stopping previous daemon (PID: ${leftoverPid})...`);
    expect(errorSpy).toHaveBeenCalledWith(`Stopping previous daemon (PID: ${scannedPid})...`);
  });
});
