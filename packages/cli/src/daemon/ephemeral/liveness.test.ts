import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  assertFleetDaemonAbsent,
  isFleetDaemonAlive,
  processStartMarker,
  readFleetPidRecord,
  signalFleetDaemon,
} from './liveness.js';
import { ensureFleetDir, pidPath } from './paths.js';

function ownMarker(): string {
  const marker = processStartMarker(process.pid);
  if (marker === null) throw new Error('The test host cannot read a process start time');
  return marker;
}

describe('fleet liveness', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'fleet-liveness-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('treats a missing PID file as absent', () => {
    expect(isFleetDaemonAlive(home)).toBe(false);
    expect(() => assertFleetDaemonAbsent(home)).not.toThrow();
  });

  it('treats a dead PID as absent so the fallback may run', async () => {
    await ensureFleetDir(home);
    await writeFile(pidPath(home), '999999999');
    expect(isFleetDaemonAlive(home)).toBe(false);
    expect(() => assertFleetDaemonAbsent(home)).not.toThrow();
  });

  it('refuses the fallback while the identity matches', async () => {
    await ensureFleetDir(home);
    await writeFile(pidPath(home), `${process.pid}\n${ownMarker()}\n`);
    expect(isFleetDaemonAlive(home)).toBe(true);

    let cause: string | undefined;
    try {
      assertFleetDaemonAbsent(home);
    } catch (error) {
      cause = (error as { cause?: string }).cause;
    }
    expect(cause).toBe('daemon-not-running');
  });

  it('treats a live PID with a different start marker as stale', async () => {
    await ensureFleetDir(home);
    await writeFile(pidPath(home), `${process.pid}\nThu Jan 01 00:00:00 1970\n`);
    expect(isFleetDaemonAlive(home)).toBe(false);
  });

  it('never signals an unrelated live process named by a stale file', async () => {
    await ensureFleetDir(home);
    await writeFile(pidPath(home), `${process.pid}\nThu Jan 01 00:00:00 1970\n`);
    expect(signalFleetDaemon('SIGTERM', home)).toBe(false);
    // The test process is still alive, so the stale marker was not trusted.
    expect(process.kill(process.pid, 0)).toBe(true);
  });

  it('reads the CLI version from the third PID line', async () => {
    await ensureFleetDir(home);
    await writeFile(pidPath(home), `${process.pid}\n${ownMarker()}\n1.2.3\n`);
    expect(readFleetPidRecord(home)?.version).toBe('1.2.3');
  });

  it('treats a two-line PID file as versionless', async () => {
    await ensureFleetDir(home);
    await writeFile(pidPath(home), `${process.pid}\n${ownMarker()}\n`);
    expect(readFleetPidRecord(home)?.version).toBeUndefined();
  });
});
