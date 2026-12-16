import type { ChildProcess } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { startFleetDaemon } from './daemon-start.js';
import type { ProcessSpawner } from './daemon-start.js';
import { processStartMarker } from '../../daemon/ephemeral/application/daemon-lifecycle.js';
import { ensureFleetDir, pidPath } from '../../daemon/ephemeral/paths.js';

const SCOPE = 'http://127.0.0.1:4321';
const VERSION = '1.2.3';

function fakeChild(pid: number): ChildProcess {
  return {
    pid,
    unref: vi.fn(),
    kill: vi.fn(),
  } as unknown as ChildProcess;
}

function ownMarker(): string {
  const marker = processStartMarker(process.pid);
  if (marker === null) throw new Error('The test host cannot read a process start time');
  return marker;
}

describe('startFleetDaemon', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'fleet-start-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('adopts a live daemon that runs the current CLI version', async () => {
    await ensureFleetDir(home, SCOPE);
    await writeFile(pidPath(home, SCOPE), `${process.pid}\n${ownMarker()}\n${VERSION}\n`);
    const spawn = vi.fn<ProcessSpawner>();

    const result = await startFleetDaemon({
      homeDir: home,
      convexUrl: SCOPE,
      version: VERSION,
      spawn,
      waitForReady: async () => true,
    });

    expect(spawn).not.toHaveBeenCalled();
    expect(result.status).toBe('already-running');
    expect(result.pid).toBe(process.pid);
  });

  it('replaces a live current-version child that fails the readiness probe', async () => {
    await ensureFleetDir(home, SCOPE);
    await writeFile(pidPath(home, SCOPE), `${process.pid}\n${ownMarker()}\n${VERSION}\n`);
    const order: string[] = [];
    const stop = vi.fn(async () => {
      order.push('stop');
      await rm(pidPath(home, SCOPE), { force: true });
      return { wasRunning: true, stopped: 0 };
    });
    const spawn = vi.fn<ProcessSpawner>().mockImplementation(() => {
      order.push('spawn');
      return fakeChild(4242);
    });
    const waitForReady = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    const result = await startFleetDaemon({
      homeDir: home,
      convexUrl: SCOPE,
      version: VERSION,
      spawn,
      stop,
      waitForReady,
    });

    expect(order).toEqual(['stop', 'spawn']);
    expect(result.status).toBe('started');
    expect(result.pid).toBe(4242);
  });

  it('stops a live daemon from another version before it spawns', async () => {
    await ensureFleetDir(home, SCOPE);
    await writeFile(pidPath(home, SCOPE), `${process.pid}\n${ownMarker()}\n0.0.1\n`);
    const order: string[] = [];
    const stop = vi.fn(async () => {
      order.push('stop');
      await rm(pidPath(home, SCOPE), { force: true });
      return { wasRunning: true, stopped: 1 };
    });
    const spawn = vi.fn<ProcessSpawner>().mockImplementation(() => {
      order.push('spawn');
      return fakeChild(4242);
    });

    const result = await startFleetDaemon({
      homeDir: home,
      convexUrl: SCOPE,
      version: VERSION,
      spawn,
      stop,
      waitForReady: async () => true,
    });

    expect(order).toEqual(['stop', 'spawn']);
    expect(stop).toHaveBeenCalledWith({ homeDir: home, convexUrl: SCOPE });
    expect(result.status).toBe('started');
    expect(result.pid).toBe(4242);
  });

  it('reports the winning daemon when a concurrent start takes the lock', async () => {
    // The loser parent must not claim the daemon it spawned, because that child
    // loses the PID-lock race and exits.
    const spawn = vi.fn<ProcessSpawner>().mockImplementation(() => {
      writeFileSync(pidPath(home, SCOPE), `${process.pid}\n${ownMarker()}\n${VERSION}\n`);
      return fakeChild(4242);
    });

    const result = await startFleetDaemon({
      homeDir: home,
      convexUrl: SCOPE,
      version: VERSION,
      spawn,
      waitForReady: async () => true,
    });

    expect(result.status).toBe('already-running');
    expect(result.pid).toBe(process.pid);
  });

  it('passes the owner URL to the child environment', async () => {
    const spawn = vi.fn<ProcessSpawner>().mockReturnValue(fakeChild(4242));

    await startFleetDaemon({
      homeDir: home,
      convexUrl: SCOPE,
      version: VERSION,
      spawn,
      waitForReady: async () => true,
    });

    const options = spawn.mock.calls[0]?.[2];
    expect(options?.env?.CHATROOM_CONVEX_URL).toBe(SCOPE);
    expect(options?.detached).toBe(true);
  });

  it('kills the child and reports not-ready when readiness fails', async () => {
    const child = fakeChild(4242);
    const spawn = vi.fn<ProcessSpawner>().mockReturnValue(child);

    const result = await startFleetDaemon({
      homeDir: home,
      convexUrl: SCOPE,
      version: VERSION,
      spawn,
      waitForReady: async () => false,
    });

    expect(result.status).toBe('not-ready');
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
  });
});
