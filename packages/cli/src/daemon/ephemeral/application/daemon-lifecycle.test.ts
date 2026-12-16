import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  acquireFleetSingleton,
  cleanupFleetFiles,
  isFleetDaemonAlive,
  processStartMarker,
  readFleetPidRecord,
  signalFleetDaemon,
} from './daemon-lifecycle.js';
import { ensureFleetDir, pidPath, socketPath } from '../paths.js';

describe('workspace host lifecycle', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'fleet-lifecycle-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('acquires the singleton once and reports the owner afterwards', async () => {
    const first = await acquireFleetSingleton(home);
    expect(first.acquired).toBe(true);
    expect(first.pid).toBe(process.pid);

    const second = await acquireFleetSingleton(home);
    expect(second.acquired).toBe(false);
    expect(second.pid).toBe(process.pid);
  });

  it('replaces a stale PID file', async () => {
    await ensureFleetDir(home);
    await writeFile(pidPath(home), '999999999');
    const result = await acquireFleetSingleton(home);
    expect(result.acquired).toBe(true);
  });

  it('reads the PID record and requires a matching start marker', async () => {
    const marker = processStartMarker(process.pid);
    if (marker === null) return;
    await ensureFleetDir(home);
    await writeFile(pidPath(home), `${process.pid}\n${marker}\n1.2.3\n`);

    expect(readFleetPidRecord(home)).toEqual({
      pid: process.pid,
      marker,
      version: '1.2.3',
    });
    expect(isFleetDaemonAlive(home)).toBe(true);

    await writeFile(pidPath(home), `${process.pid}\nnot-the-marker\n1.2.3\n`);
    expect(isFleetDaemonAlive(home)).toBe(false);
  });

  it('never signals a stale PID file', async () => {
    const marker = processStartMarker(process.pid);
    if (marker === null) return;
    await ensureFleetDir(home);
    await writeFile(pidPath(home), `${process.pid}\nwrong\n1.2.3\n`);
    expect(signalFleetDaemon('SIGTERM', home)).toBe(false);
  });

  it('cleans up the PID and stale socket files without failing on missing files', async () => {
    await ensureFleetDir(home);
    await writeFile(pidPath(home), '1\n');
    await writeFile(socketPath(home), '');
    await cleanupFleetFiles(home);
    await expect(stat(pidPath(home))).rejects.toBeTruthy();
    await expect(stat(socketPath(home))).rejects.toBeTruthy();
    await expect(cleanupFleetFiles(home)).resolves.toBeUndefined();
  });
});
