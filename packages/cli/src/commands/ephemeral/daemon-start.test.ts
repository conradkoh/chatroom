import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fleetDaemonStart } from './daemon-start.js';
import type { ProcessSpawner } from './daemon-start.js';
import { processStartMarker } from '../../daemon/ephemeral/liveness.js';
import { ensureFleetDir, pidPath } from '../../daemon/ephemeral/paths.js';

describe('fleetDaemonStart', () => {
  let home: string;
  let lines: string[];
  let logSpy: { mockRestore: () => void };

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'fleet-start-'));
    lines = [];
    logSpy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    });
  });

  afterEach(async () => {
    logSpy.mockRestore();
    await rm(home, { recursive: true, force: true });
  });

  it('spawns nothing when the identity file names a live daemon', async () => {
    const marker = processStartMarker(process.pid);
    if (marker === null) throw new Error('The test host cannot read a process start time');
    await ensureFleetDir(home);
    await writeFile(pidPath(home), `${process.pid}\n${marker}\n`);

    const spawn = vi.fn<ProcessSpawner>();
    await fleetDaemonStart({ homeDir: home, spawn });

    expect(spawn).not.toHaveBeenCalled();
    expect(lines.join('\n')).toContain('already running');
    expect(lines.join('\n')).toContain(String(process.pid));
  });
});
