import { describe, expect, it, vi } from 'vitest';

import { createDaemonStartupProgress } from './startup-progress.js';
import type { AgentLogSink, LogEntry } from '../infrastructure/repository/log/index.js';

const DAEMON_STARTUP_LOG_SOURCE = 'daemon.startup';

function recordingSink() {
  const entries: LogEntry[] = [];
  const sink: AgentLogSink = { write: (entry) => entries.push(entry) };
  return { entries, sink };
}

describe('createDaemonStartupProgress', () => {
  it('buffers entries until the machine id is bound, then flushes in order with a source and machineId', () => {
    const { entries, sink } = recordingSink();
    const printed: string[] = [];
    const progress = createDaemonStartupProgress({
      startedAt: 1_000,
      logSink: sink,
      now: () => 1_500,
      print: (line) => printed.push(line),
    });

    progress.record('lock-cleanup', 'startup lock acquired and cleanup complete');
    progress.record('auth-machine', 'authentication and machine registration complete');
    expect(entries).toHaveLength(0);

    progress.bindMachineId('machine-1');
    expect(entries).toHaveLength(2);
    expect(entries.map((entry) => entry.metadata?.phase)).toEqual(['lock-cleanup', 'auth-machine']);
    // Same clock reading still yields strictly increasing timestamps.
    expect(entries.map((entry) => entry.timestamp)).toEqual([1_500, 1_501]);
    for (const entry of entries) {
      expect(entry.level).toBe('info');
      expect(entry.source).toBe(DAEMON_STARTUP_LOG_SOURCE);
      expect(entry.metadata?.machineId).toBe('machine-1');
      expect(entry.metadata).not.toHaveProperty('chatroomId');
    }
    expect(printed).toHaveLength(2);
  });

  it('keeps the machine id of entries emitted before a later rebind', () => {
    const { entries, sink } = recordingSink();
    const progress = createDaemonStartupProgress({
      startedAt: 1_000,
      logSink: sink,
      now: () => 2_000,
    });

    progress.bindMachineId('machine-before-rotation');
    progress.record('lock-cleanup', 'startup lock acquired and cleanup complete');
    progress.bindMachineId('machine-after-rotation');
    progress.record('auth-machine', 'authentication and machine registration complete');

    expect(entries.map((entry) => entry.metadata?.machineId)).toEqual([
      'machine-before-rotation',
      'machine-after-rotation',
    ]);
  });

  it('records a failed step with its error reason and deduplicates repeated phases', () => {
    const { entries, sink } = recordingSink();
    const progress = createDaemonStartupProgress({
      startedAt: 1_000,
      logSink: sink,
      now: () => 2_000,
    });
    progress.bindMachineId('machine-1');

    progress.record('ai-gateway', 'AI gateway did not start', {
      level: 'warn',
      error: new Error('bind failed'),
    });
    progress.record('ai-gateway', 'AI gateway did not start', {
      level: 'warn',
      error: new Error('bind failed again'),
    });

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      level: 'warn',
      message: 'AI gateway did not start: bind failed',
      metadata: expect.objectContaining({ phase: 'ai-gateway' }),
    });
  });

  it('records command readiness with elapsed milliseconds from daemon start', () => {
    const { entries, sink } = recordingSink();
    const progress = createDaemonStartupProgress({
      startedAt: 10_000,
      logSink: sink,
      now: () => 12_345,
    });
    progress.bindMachineId('machine-1');

    progress.recordCommandReady();

    expect(entries).toHaveLength(1);
    expect(entries[0]!.message).toContain('command processing ready');
    expect(entries[0]!.message).toContain('2345 ms');
    expect(entries[0]!.metadata).toMatchObject({
      machineId: 'machine-1',
      phase: 'command-ready',
      elapsedMs: 2345,
    });
  });

  it('writes to stdout even when no log sink is configured', () => {
    const print = vi.fn();
    const progress = createDaemonStartupProgress({
      startedAt: 1_000,
      now: () => 2_000,
      print,
    });
    progress.bindMachineId('machine-1');

    progress.record('subscribers', 'subscribers started');

    expect(print).toHaveBeenCalledWith(expect.stringContaining('subscribers started'));
  });
});
