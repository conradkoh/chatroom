import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { assertFleetDaemonAbsent, isFleetDaemonAlive } from './liveness.js';
import { ensureFleetDir, pidPath } from './paths.js';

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

  it('refuses the fallback while a live daemon owns the state', async () => {
    await ensureFleetDir(home);
    await writeFile(pidPath(home), String(process.pid));
    expect(isFleetDaemonAlive(home)).toBe(true);

    let cause: string | undefined;
    try {
      assertFleetDaemonAbsent(home);
    } catch (error) {
      cause = (error as { cause?: string }).cause;
    }
    expect(cause).toBe('daemon-not-running');
  });
});
