import { Effect, Layer } from 'effect';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { onDaemonShutdownEffect } from './on-daemon-shutdown.js';
import {
  DaemonAgentProcessManagerService,
  DaemonSessionService,
} from '../../daemon/entry/daemon-services.js';

type Agent = {
  chatroomId: string;
  role: string;
  slot: { pid?: number; workingDir?: string };
};

function runShutdown({
  activeAgents = [],
  stop = vi.fn().mockReturnValue(Effect.succeed({ success: true })),
  recover = vi.fn().mockResolvedValue({ released: 2, skipped: 0 }),
  flush = vi.fn().mockResolvedValue(undefined),
}: {
  activeAgents?: Agent[];
  stop?: ReturnType<typeof vi.fn>;
  recover?: ReturnType<typeof vi.fn>;
  flush?: ReturnType<typeof vi.fn>;
} = {}) {
  const session = {
    sessionId: 'session',
    machineId: 'machine',
    taskService: { recoverInFlightTasks: recover, flushTaskProjections: flush },
    backend: { mutation: vi.fn().mockResolvedValue(undefined) },
  };
  const agentPm = {
    listActive: () => activeAgents,
    whenTurnEndsIdle: () => Effect.succeed(undefined),
    stop,
  };
  const shutdownAllCommands = vi.fn().mockResolvedValue(undefined);
  const effect = Effect.runPromise(
    onDaemonShutdownEffect({ shutdownAllCommands }).pipe(
      Effect.provide(
        Layer.merge(
          Layer.succeed(DaemonAgentProcessManagerService, agentPm as never),
          Layer.succeed(DaemonSessionService, session as never)
        )
      )
    )
  );
  return { effect, stop, recover, flush, session, shutdownAllCommands };
}

describe('onDaemonShutdownEffect', () => {
  afterEach(() => vi.restoreAllMocks());

  test('confirms all direct manager stops before automatic recovery and flushes projections', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const stop = vi.fn().mockReturnValue(Effect.succeed({ success: true }));
    const recover = vi.fn().mockImplementation(async () => ({ released: 2, skipped: 0 }));
    const flush = vi.fn().mockResolvedValue(undefined);
    const { effect, session } = runShutdown({
      activeAgents: [
        { chatroomId: 'room-a', role: 'planner', slot: { pid: 101, workingDir: '/a' } },
        { chatroomId: 'room-b', role: 'builder', slot: { pid: 202, workingDir: '/b' } },
      ],
      stop,
      recover,
      flush,
    });
    await effect;

    expect(stop).toHaveBeenNthCalledWith(1, {
      chatroomId: 'room-a',
      role: 'planner',
      reason: 'daemon.shutdown',
      pid: 101,
      workingDir: '/a',
    });
    expect(stop).toHaveBeenNthCalledWith(2, {
      chatroomId: 'room-b',
      role: 'builder',
      reason: 'daemon.shutdown',
      pid: 202,
      workingDir: '/b',
    });
    expect(stop.mock.invocationCallOrder[1]).toBeLessThan(recover.mock.invocationCallOrder[0]);
    expect(recover).toHaveBeenCalledOnce();
    expect(recover).toHaveBeenCalledWith({ mode: 'automatic' });
    expect(log.mock.calls.flat().join(' ')).toContain('Shutdown stops: 2 stopped');
    expect(log.mock.calls.flat().join(' ')).toContain('Released 2 in-flight task(s) to pending');
    expect(flush).toHaveBeenCalledOnce();
    expect(recover.mock.invocationCallOrder[0]).toBeLessThan(flush.mock.invocationCallOrder[0]);
    // The offline marker is the last backend write, after the projection flush.
    expect(session.backend.mutation).toHaveBeenCalledTimes(1);
    expect(flush.mock.invocationCallOrder[0]).toBeLessThan(
      session.backend.mutation.mock.invocationCallOrder[0]
    );
  });

  test('recovers automatically when there are no local active slots', async () => {
    const { effect, stop, recover, flush } = runShutdown({ activeAgents: [] });
    await effect;
    expect(stop).not.toHaveBeenCalled();
    expect(recover).toHaveBeenCalledOnce();
    expect(recover).toHaveBeenCalledWith({ mode: 'automatic' });
    expect(flush).toHaveBeenCalledOnce();
  });

  test('logs a projection flush failure and continues shutdown', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const recover = vi.fn().mockResolvedValue({ released: 0, skipped: 0 });
    const flush = vi.fn().mockRejectedValue(new Error('outbox closed'));
    const { effect, session } = runShutdown({ recover, flush });
    await expect(effect).resolves.toBeUndefined();
    expect(flush).toHaveBeenCalledOnce();
    expect(warn.mock.calls.flat().join(' ')).toContain(
      'Failed to flush task projections on shutdown: outbox closed'
    );
    expect(session.backend.mutation).toHaveBeenCalledTimes(1);
  });

  test('flushes queued projections even when task recovery fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const recover = vi.fn().mockRejectedValue(new Error('store closed'));
    const flush = vi.fn().mockResolvedValue(undefined);
    const { effect } = runShutdown({ recover, flush });

    await expect(effect).resolves.toBeUndefined();

    expect(warn.mock.calls.flat().join(' ')).toContain(
      'Failed to recover in-flight tasks on shutdown: store closed'
    );
    expect(flush).toHaveBeenCalledOnce();
  });

  test('skips all recovery when a stop throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const stop = vi.fn().mockReturnValue(Effect.fail(new Error('process unavailable')));
    const recover = vi.fn();
    const flush = vi.fn();
    const { effect } = runShutdown({
      activeAgents: [{ chatroomId: 'room', role: 'planner', slot: {} }],
      stop,
      recover,
      flush,
    });
    await effect;
    expect(recover).not.toHaveBeenCalled();
    expect(flush).not.toHaveBeenCalled();
    expect(warn.mock.calls.flat().join(' ')).toContain(
      'Skipped task recovery because 1 agent stop(s) failed'
    );
  });

  test('continues stopping agents after a rejected stop promise', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const stop = vi
      .fn()
      .mockReturnValueOnce(Effect.promise(() => Promise.reject(new Error('process unavailable'))))
      .mockReturnValueOnce(Effect.succeed({ success: true }));
    const recover = vi.fn();
    const { effect, session } = runShutdown({
      activeAgents: [
        { chatroomId: 'room-a', role: 'planner', slot: { pid: 101, workingDir: '/a' } },
        { chatroomId: 'room-b', role: 'builder', slot: { pid: 202, workingDir: '/b' } },
      ],
      stop,
      recover,
    });

    await expect(effect).resolves.toBeUndefined();

    expect(stop).toHaveBeenCalledTimes(2);
    expect(stop.mock.invocationCallOrder[0]).toBeLessThan(stop.mock.invocationCallOrder[1]);
    expect(recover).not.toHaveBeenCalled();
    expect(warn.mock.calls.flat().join(' ')).toContain('planner@room-a');
    expect(warn.mock.calls.flat().join(' ')).toContain('process unavailable');
    expect(session.backend.mutation).toHaveBeenCalledTimes(1);
  });

  test('skips all recovery when a stop returns success false', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const stop = vi.fn().mockReturnValue(Effect.succeed({ success: false }));
    const recover = vi.fn();
    const { effect } = runShutdown({
      activeAgents: [{ chatroomId: 'room', role: 'planner', slot: {} }],
      stop,
      recover,
    });
    await effect;
    expect(recover).not.toHaveBeenCalled();
    expect(warn.mock.calls.flat().join(' ')).toContain('stop was not confirmed');
  });

  test('logs recovery failure after confirmed stops and continues shutdown', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const stop = vi.fn().mockReturnValue(Effect.succeed({ success: true }));
    const recover = vi.fn().mockRejectedValue(new Error('backend down'));
    const { effect } = runShutdown({
      activeAgents: [{ chatroomId: 'room', role: 'planner', slot: {} }],
      stop,
      recover,
    });
    await expect(effect).resolves.toBeUndefined();
    expect(stop).toHaveBeenCalledOnce();
    expect(recover).toHaveBeenCalledWith({ mode: 'automatic' });
    expect(warn.mock.calls.flat().join(' ')).toContain(
      'Failed to recover in-flight tasks on shutdown: backend down'
    );
  });
});
