import type { ChildProcess } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fleetDaemonStart } from './daemon-start.js';
import type { ProcessSpawner } from './daemon-start.js';
import { processStartMarker } from '../../daemon/ephemeral/liveness.js';
import { ensureFleetDir, pidPath } from '../../daemon/ephemeral/paths.js';

const { waitForFleetReady } = vi.hoisted(() => ({ waitForFleetReady: vi.fn() }));

vi.mock('../../daemon/ephemeral/client/fleet-channel-client.js', () => ({ waitForFleetReady }));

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
    waitForFleetReady.mockResolvedValue(true);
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

  it('warns and returns when the fleet is not ready and fatal is false', async () => {
    waitForFleetReady.mockResolvedValue(false);
    const child = { pid: 4242, unref: vi.fn(), kill: vi.fn() } as unknown as ChildProcess;
    const spawn = vi.fn<ProcessSpawner>(() => child);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

    try {
      await fleetDaemonStart({ homeDir: home, spawn, fatal: false });

      expect(exit).not.toHaveBeenCalled();
      expect(child.kill).toHaveBeenCalledWith('SIGTERM');
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('did not accept connections'));
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('fleet.log'));
    } finally {
      exit.mockRestore();
      warn.mockRestore();
    }
  });

  it('exits 1 when the fleet is not ready and fatal is not set', async () => {
    waitForFleetReady.mockResolvedValue(false);
    const child = { pid: 4242, unref: vi.fn(), kill: vi.fn() } as unknown as ChildProcess;
    const spawn = vi.fn<ProcessSpawner>(() => child);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

    try {
      await fleetDaemonStart({ homeDir: home, spawn });

      expect(exit).toHaveBeenCalledWith(1);
      expect(child.kill).toHaveBeenCalledWith('SIGTERM');
      expect(error).toHaveBeenCalledWith(expect.stringContaining('did not accept connections'));
    } finally {
      exit.mockRestore();
      error.mockRestore();
    }
  });

  it('exits 1 when the entry point is missing and fatal is not set', async () => {
    const originalArgv = process.argv;
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const spawn = vi.fn<ProcessSpawner>();

    try {
      process.argv = originalArgv.slice(0, 1);

      await fleetDaemonStart({ homeDir: home, spawn });

      expect(spawn).not.toHaveBeenCalled();
      expect(exit).toHaveBeenCalledWith(1);
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('Cannot resolve the CLI entry point')
      );
    } finally {
      process.argv = originalArgv;
      exit.mockRestore();
      error.mockRestore();
    }
  });

  it('warns and returns when the entry point is missing and fatal is false', async () => {
    const originalArgv = process.argv;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const spawn = vi.fn<ProcessSpawner>();

    try {
      process.argv = originalArgv.slice(0, 1);

      await fleetDaemonStart({ homeDir: home, spawn, fatal: false });

      expect(spawn).not.toHaveBeenCalled();
      expect(exit).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('Cannot resolve the CLI entry point')
      );
    } finally {
      process.argv = originalArgv;
      exit.mockRestore();
      warn.mockRestore();
    }
  });
});
