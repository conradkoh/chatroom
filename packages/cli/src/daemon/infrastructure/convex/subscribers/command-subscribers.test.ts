import {
  MACHINE_COMMAND_CLAIM_BATCH_SIZE,
  MACHINE_COMMAND_DRAIN_RETRY_MS,
  MACHINE_COMMAND_HANDLER_RECOVERY_WINDOW_MS,
  MACHINE_COMMAND_HANDLER_TIMEOUT_MS,
} from '@workspace/backend/config/reliability.js';
import type { ConvexClient } from 'convex/browser';
import { getFunctionName } from 'convex/server';
import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, it, vi } from 'vitest';

import {
  type MachineCommandReadiness,
  startMachineCommandInboxSubscriber,
} from './machine-command-inbox.js';
import { api } from '../../../../api.js';

const SESSION_ID = 'session-test' as SessionId;
const MACHINE_ID = 'machine-test';
const CLAIMED = {
  commandId: 'cmd-1',
  machineId: MACHINE_ID,
  type: 'daemon.ping' as const,
  deadline: Date.now() + 60_000,
  timestamp: Date.now(),
};
const tick = () => new Promise((r) => setTimeout(r, 0));
const alwaysReady: MachineCommandReadiness = { isReady: () => true, onReady: () => () => {} };

/** Fake readiness port: the test controls when the daemon can run commands. */
function createReadinessGate(initiallyReady: boolean) {
  let ready = initiallyReady;
  const listeners = new Set<() => void>();
  return {
    port: {
      isReady: () => ready,
      onReady(listener: () => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    } satisfies MachineCommandReadiness,
    open() {
      ready = true;
      for (const listener of [...listeners]) listener();
    },
    close() {
      ready = false;
    },
  };
}

/** Counts calls to a Convex function by name. */
const callsTo = (mutation: unknown, ref: unknown) =>
  (mutation as { mock: { calls: unknown[][] } }).mock.calls.filter(
    ([called]) => getFunctionName(called as never) === getFunctionName(ref as never)
  ).length;
const CLAIM_NEXT = api.daemon.machineCommandInbox.claimNext;
const CLAIM_NEXT_BATCH = api.daemon.machineCommandInbox.claimNextBatch;
const ACKNOWLEDGE = api.daemon.machineCommandInbox.acknowledge;
const RENEW_CLAIM = api.daemon.machineCommandInbox.renewClaim;
const claimCalls = (mutation: unknown) =>
  callsTo(mutation, CLAIM_NEXT_BATCH) + callsTo(mutation, CLAIM_NEXT);
/** Counts acknowledge calls for one command id. */
const acknowledgeCallsFor = (mutation: unknown, commandId: string) =>
  (mutation as { mock: { calls: unknown[][] } }).mock.calls.filter(
    ([called, args]) =>
      getFunctionName(called as never) === getFunctionName(ACKNOWLEDGE as never) &&
      (args as { commandId?: string } | undefined)?.commandId === commandId
  ).length;
function createInboxMockWsClient(
  options: { missingClaimBatch?: boolean; claimBatchFailures?: number } = {}
) {
  const callbacks: ((result: unknown) => void)[] = [];
  const claims: unknown[] = [];
  let claimBatchFailures = options.claimBatchFailures ?? 0;
  const mutation = vi.fn(async (ref: unknown, args?: { limit?: number }) => {
    const name = getFunctionName(ref as never);
    if (name === getFunctionName(CLAIM_NEXT_BATCH)) {
      if (options.missingClaimBatch) {
        throw new Error(
          "Could not find public function for 'daemon/machineCommandInbox:claimNextBatch'"
        );
      }
      if (claimBatchFailures > 0) {
        claimBatchFailures -= 1;
        throw new Error('claimNextBatch failed');
      }
      return claims.splice(0, args?.limit ?? 1);
    }
    if (name === getFunctionName(CLAIM_NEXT)) return claims.shift() ?? null;
    return null;
  });
  const wsClient = {
    onUpdate: vi.fn((_q, _a, cb) => {
      callbacks.push(cb);
      return vi.fn();
    }),
    mutation,
    query: vi.fn(),
  } as unknown as ConvexClient;
  return {
    wsClient,
    mutation,
    emitWatch: (result: unknown) => callbacks.forEach((cb) => cb(result)),
    queueClaims: (...items: unknown[]) => claims.push(...items),
  };
}

describe('machine command inbox subscriber', () => {
  it('claims and forwards claimed command on watch nudge', async () => {
    const events: unknown[] = [];
    const mock = createInboxMockWsClient();
    mock.queueClaims(CLAIMED);
    const handle = startMachineCommandInboxSubscriber(
      { wsClient: mock.wsClient, sessionId: SESSION_ID, machineId: MACHINE_ID },
      alwaysReady,
      async (c) => {
        events.push({ type: 'command.received', commandId: c.commandId, claimedCommand: c });
      }
    );
    await new Promise((r) => setTimeout(r, 0));
    mock.emitWatch({ commandId: CLAIMED.commandId });
    await new Promise((r) => setTimeout(r, 0));
    await handle.stop();
    expect(mock.mutation).toHaveBeenCalled();
    expect(events).toContainEqual({
      type: 'command.received',
      commandId: CLAIMED.commandId,
      claimedCommand: CLAIMED,
    });
  });
  it('serializes the same agent while running different roles in the same workspace in parallel', async () => {
    const mock = createInboxMockWsClient();
    const seen: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    mock.queueClaims(
      {
        ...CLAIMED,
        commandId: 'a',
        type: 'agent.requestStart',
        chatroomId: 'room-1',
        role: 'planner',
        workingDir: '/workspace/a',
      },
      {
        ...CLAIMED,
        commandId: 'b',
        type: 'agent.restart',
        chatroomId: 'room-1',
        role: 'builder',
        workingDir: '/workspace/a',
      },
      {
        ...CLAIMED,
        commandId: 'c',
        type: 'agent.requestStart',
        chatroomId: 'room-1',
        role: 'planner',
        workingDir: '/workspace/a',
      }
    );
    const handle = startMachineCommandInboxSubscriber(
      { wsClient: mock.wsClient, sessionId: SESSION_ID, machineId: MACHINE_ID },
      alwaysReady,
      async (c) => {
        seen.push(c.commandId);
        if (c.commandId === 'a') await gate;
      }
    );
    await new Promise((r) => setTimeout(r, 0));
    mock.emitWatch({ commandId: 'a' });
    mock.emitWatch({ commandId: 'b' });
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toEqual(['a', 'b']);
    release();
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toEqual(['a', 'b', 'c']);
    await handle.stop();
  });

  it('drains an in-progress start before a marked room-wide stop', async () => {
    const mock = createInboxMockWsClient();
    const seen: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    mock.queueClaims(
      {
        ...CLAIMED,
        commandId: 'old-start',
        type: 'agent.requestStart',
        chatroomId: 'room-1',
        role: 'builder',
        workingDir: '/workspace/a',
      },
      {
        ...CLAIMED,
        commandId: 'room-stop',
        type: 'agent.stop',
        chatroomId: 'room-1',
        teamSwitchChatroomId: 'room-1',
      }
    );
    const handle = startMachineCommandInboxSubscriber(
      { wsClient: mock.wsClient, sessionId: SESSION_ID, machineId: MACHINE_ID },
      alwaysReady,
      async (c) => {
        seen.push(c.commandId);
        if (c.commandId === 'old-start') await gate;
      }
    );
    await tick();
    mock.emitWatch({ commandId: 'old-start' });
    mock.emitWatch({ commandId: 'room-stop' });
    await tick();
    // The room-wide stop waits for the in-progress start to finish.
    expect(seen).toEqual(['old-start']);
    release();
    await tick();
    expect(seen).toEqual(['old-start', 'room-stop']);
    await handle.stop();
  });

  it('runs a queued marked stop when readiness turns on after reconnect', async () => {
    const mock = createInboxMockWsClient();
    const gate = createReadinessGate(false);
    mock.queueClaims({
      ...CLAIMED,
      commandId: 'marked-stop',
      type: 'agent.stop',
      chatroomId: 'room-1',
      teamSwitchChatroomId: 'room-1',
    });
    const onClaimed = vi.fn(async () => {});
    const handle = startMachineCommandInboxSubscriber(
      { wsClient: mock.wsClient, sessionId: SESSION_ID, machineId: MACHINE_ID },
      gate.port,
      onClaimed
    );
    await tick();
    expect(onClaimed).not.toHaveBeenCalled();
    gate.open();
    await tick();
    expect(onClaimed).toHaveBeenCalledWith(
      expect.objectContaining({ commandId: 'marked-stop', teamSwitchChatroomId: 'room-1' })
    );
    await handle.stop();
  });

  it('claims nothing and acknowledges nothing while the command handler is not registered', async () => {
    const mock = createInboxMockWsClient();
    const gate = createReadinessGate(false);
    mock.queueClaims(CLAIMED);
    const onClaimed = vi.fn(async () => {});
    const handle = startMachineCommandInboxSubscriber(
      { wsClient: mock.wsClient, sessionId: SESSION_ID, machineId: MACHINE_ID },
      gate.port,
      onClaimed
    );
    await tick();
    mock.emitWatch({ commandId: CLAIMED.commandId });
    await tick();
    expect(claimCalls(mock.mutation)).toBe(0);
    expect(onClaimed).not.toHaveBeenCalled();
    expect(callsTo(mock.mutation, ACKNOWLEDGE)).toBe(0);
    await handle.stop();
  });

  it('claims, runs and acknowledges the queued command once readiness turns on, with no watch nudge', async () => {
    const mock = createInboxMockWsClient();
    const gate = createReadinessGate(false);
    mock.queueClaims(CLAIMED);
    const onClaimed = vi.fn(async () => {});
    const handle = startMachineCommandInboxSubscriber(
      { wsClient: mock.wsClient, sessionId: SESSION_ID, machineId: MACHINE_ID },
      gate.port,
      onClaimed
    );
    await tick();
    gate.open();
    await tick();
    expect(onClaimed).toHaveBeenCalledWith(CLAIMED);
    expect(callsTo(mock.mutation, ACKNOWLEDGE)).toBe(1);
    await handle.stop();
  });

  it('stops claiming once readiness is cleared', async () => {
    const mock = createInboxMockWsClient();
    const gate = createReadinessGate(true);
    const onClaimed = vi.fn(async () => {});
    const handle = startMachineCommandInboxSubscriber(
      { wsClient: mock.wsClient, sessionId: SESSION_ID, machineId: MACHINE_ID },
      gate.port,
      onClaimed
    );
    await tick();
    const claimsBefore = claimCalls(mock.mutation);
    gate.close();
    mock.queueClaims(CLAIMED);
    mock.emitWatch({ commandId: CLAIMED.commandId });
    await tick();
    expect(claimCalls(mock.mutation)).toBe(claimsBefore);
    expect(onClaimed).not.toHaveBeenCalled();
    await handle.stop();
  });

  it('claims a pending batch in one mutation and enqueues it in order', async () => {
    const mock = createInboxMockWsClient();
    const seen: string[] = [];
    mock.queueClaims(
      {
        ...CLAIMED,
        commandId: 'a',
        type: 'agent.requestStart',
        chatroomId: 'room-1',
        role: 'planner',
        workingDir: '/workspace/a',
      },
      {
        ...CLAIMED,
        commandId: 'b',
        type: 'agent.restart',
        chatroomId: 'room-2',
        role: 'builder',
        workingDir: '/workspace/b',
      },
      {
        ...CLAIMED,
        commandId: 'c',
        type: 'agent.requestStart',
        chatroomId: 'room-3',
        role: 'reviewer',
        workingDir: '/workspace/c',
      }
    );
    const handle = startMachineCommandInboxSubscriber(
      { wsClient: mock.wsClient, sessionId: SESSION_ID, machineId: MACHINE_ID },
      alwaysReady,
      async (c) => {
        seen.push(c.commandId);
      }
    );
    await tick();
    await handle.stop();
    const batchCall = mock.mutation.mock.calls.find(
      ([ref]) => getFunctionName(ref as never) === getFunctionName(CLAIM_NEXT_BATCH)
    );
    expect(batchCall?.[1]).toMatchObject({ limit: MACHINE_COMMAND_CLAIM_BATCH_SIZE });
    expect(callsTo(mock.mutation, CLAIM_NEXT_BATCH)).toBe(1);
    expect(callsTo(mock.mutation, CLAIM_NEXT)).toBe(0);
    expect(seen).toEqual(['a', 'b', 'c']);
  });

  it('claims again when a batch fills the limit and stops on a short batch', async () => {
    const mock = createInboxMockWsClient();
    const seen: string[] = [];
    const ids = Array.from(
      { length: MACHINE_COMMAND_CLAIM_BATCH_SIZE },
      (_, index) => `cmd-${index}`
    );
    mock.queueClaims(...ids.map((commandId) => ({ ...CLAIMED, commandId })));
    const handle = startMachineCommandInboxSubscriber(
      { wsClient: mock.wsClient, sessionId: SESSION_ID, machineId: MACHINE_ID },
      alwaysReady,
      async (c) => {
        seen.push(c.commandId);
      }
    );
    await tick();
    await handle.stop();
    expect(callsTo(mock.mutation, CLAIM_NEXT_BATCH)).toBe(2);
    expect(callsTo(mock.mutation, CLAIM_NEXT)).toBe(0);
    expect(seen).toEqual(ids);
  });

  it('retries the drain after a claim error with no watch nudge or readiness event', async () => {
    vi.useFakeTimers();
    try {
      const mock = createInboxMockWsClient({ claimBatchFailures: 1 });
      mock.queueClaims(CLAIMED);
      const onClaimed = vi.fn(async () => {});
      const handle = startMachineCommandInboxSubscriber(
        { wsClient: mock.wsClient, sessionId: SESSION_ID, machineId: MACHINE_ID },
        alwaysReady,
        onClaimed
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(onClaimed).not.toHaveBeenCalled();
      expect(callsTo(mock.mutation, ACKNOWLEDGE)).toBe(0);
      await vi.advanceTimersByTimeAsync(MACHINE_COMMAND_DRAIN_RETRY_MS - 1);
      expect(onClaimed).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(onClaimed).toHaveBeenCalledWith(CLAIMED);
      expect(callsTo(mock.mutation, ACKNOWLEDGE)).toBe(1);
      await handle.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears the pending drain retry timer on stop', async () => {
    vi.useFakeTimers();
    try {
      const mock = createInboxMockWsClient({ claimBatchFailures: 1 });
      mock.queueClaims(CLAIMED);
      const onClaimed = vi.fn(async () => {});
      const handle = startMachineCommandInboxSubscriber(
        { wsClient: mock.wsClient, sessionId: SESSION_ID, machineId: MACHINE_ID },
        alwaysReady,
        onClaimed
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.getTimerCount()).toBe(1);
      await handle.stop();
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(MACHINE_COMMAND_DRAIN_RETRY_MS);
      expect(callsTo(mock.mutation, CLAIM_NEXT_BATCH)).toBe(1);
      expect(onClaimed).not.toHaveBeenCalled();
      expect(callsTo(mock.mutation, ACKNOWLEDGE)).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('releases the tail after the handler timeout, skips acknowledgement and retries until the recovery window ends', async () => {
    vi.useFakeTimers();
    try {
      const mock = createInboxMockWsClient();
      mock.queueClaims({ ...CLAIMED, commandId: 'hung' }, { ...CLAIMED, commandId: 'next' });
      let settleHung!: () => void;
      const hungHandler = new Promise<void>((resolve) => {
        settleHung = resolve;
      });
      const seen: string[] = [];
      const handle = startMachineCommandInboxSubscriber(
        { wsClient: mock.wsClient, sessionId: SESSION_ID, machineId: MACHINE_ID },
        alwaysReady,
        async (c) => {
          seen.push(c.commandId);
          if (c.commandId === 'hung') await hungHandler;
        }
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(seen).toEqual(['hung']);

      await vi.advanceTimersByTimeAsync(MACHINE_COMMAND_HANDLER_TIMEOUT_MS - 1);
      expect(seen).toEqual(['hung']);

      await vi.advanceTimersByTimeAsync(1);
      // The timed-out handler released the machine tail, so the next queued command runs.
      expect(seen).toEqual(['hung', 'next']);
      expect(acknowledgeCallsFor(mock.mutation, 'hung')).toBe(0);
      expect(acknowledgeCallsFor(mock.mutation, 'next')).toBe(1);

      // Lease renewal for the timed-out row stopped at the timeout.
      const renewCallsAtTimeout = callsTo(mock.mutation, RENEW_CLAIM);
      expect(renewCallsAtTimeout).toBeGreaterThan(0);
      await vi.advanceTimersByTimeAsync(MACHINE_COMMAND_DRAIN_RETRY_MS * 2);
      expect(callsTo(mock.mutation, RENEW_CLAIM)).toBe(renewCallsAtTimeout);

      // A late handler completion after the timeout must not acknowledge.
      settleHung();
      await vi.advanceTimersByTimeAsync(0);
      expect(acknowledgeCallsFor(mock.mutation, 'hung')).toBe(0);
      expect(callsTo(mock.mutation, ACKNOWLEDGE)).toBe(1);

      // Drain retries run every 10s for the 3 min window: 1 initial claim + 18 retries.
      await vi.advanceTimersByTimeAsync(
        MACHINE_COMMAND_HANDLER_RECOVERY_WINDOW_MS + MACHINE_COMMAND_DRAIN_RETRY_MS * 3
      );
      expect(claimCalls(mock.mutation)).toBe(19);
      await vi.advanceTimersByTimeAsync(MACHINE_COMMAND_DRAIN_RETRY_MS * 5);
      expect(claimCalls(mock.mutation)).toBe(19);

      await handle.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('releases the agent workspace tail of a command that hits the handler timeout', async () => {
    vi.useFakeTimers();
    try {
      const mock = createInboxMockWsClient();
      const agentCommand = {
        ...CLAIMED,
        type: 'agent.restart' as const,
        chatroomId: 'room-1',
        role: 'builder',
        workingDir: '/workspace/a',
      };
      mock.queueClaims(
        { ...agentCommand, commandId: 'hung-restart' },
        { ...agentCommand, commandId: 'next-restart' }
      );
      let settleHung!: () => void;
      const hungHandler = new Promise<void>((resolve) => {
        settleHung = resolve;
      });
      const seen: string[] = [];
      const handle = startMachineCommandInboxSubscriber(
        { wsClient: mock.wsClient, sessionId: SESSION_ID, machineId: MACHINE_ID },
        alwaysReady,
        async (c) => {
          seen.push(c.commandId);
          if (c.commandId === 'hung-restart') await hungHandler;
        }
      );
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(MACHINE_COMMAND_HANDLER_TIMEOUT_MS);
      // The workspace tail released, so the next restart of the same agent runs.
      expect(seen).toEqual(['hung-restart', 'next-restart']);
      expect(acknowledgeCallsFor(mock.mutation, 'hung-restart')).toBe(0);
      expect(acknowledgeCallsFor(mock.mutation, 'next-restart')).toBe(1);
      settleHung();
      await handle.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('swallows a rejection from a handler abandoned by the timeout', async () => {
    vi.useFakeTimers();
    try {
      const mock = createInboxMockWsClient();
      mock.queueClaims({ ...CLAIMED, commandId: 'hung' });
      let failHung!: (error: Error) => void;
      const hungHandler = new Promise<void>((_resolve, reject) => {
        failHung = reject;
      });
      const handle = startMachineCommandInboxSubscriber(
        { wsClient: mock.wsClient, sessionId: SESSION_ID, machineId: MACHINE_ID },
        alwaysReady,
        () => hungHandler
      );
      await vi.advanceTimersByTimeAsync(MACHINE_COMMAND_HANDLER_TIMEOUT_MS);
      failHung(new Error('handler failed after the timeout'));
      await vi.advanceTimersByTimeAsync(0);
      expect(acknowledgeCallsFor(mock.mutation, 'hung')).toBe(0);
      await handle.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('falls back to single claimNext when the backend has no claimNextBatch', async () => {
    const mock = createInboxMockWsClient({ missingClaimBatch: true });
    const seen: string[] = [];
    mock.queueClaims({ ...CLAIMED, commandId: 'a' }, { ...CLAIMED, commandId: 'b' });
    const handle = startMachineCommandInboxSubscriber(
      { wsClient: mock.wsClient, sessionId: SESSION_ID, machineId: MACHINE_ID },
      alwaysReady,
      async (c) => {
        seen.push(c.commandId);
      }
    );
    await tick();
    await handle.stop();
    expect(seen).toEqual(['a', 'b']);
    expect(callsTo(mock.mutation, CLAIM_NEXT_BATCH)).toBe(1);
    expect(callsTo(mock.mutation, CLAIM_NEXT)).toBe(3);
    expect(callsTo(mock.mutation, ACKNOWLEDGE)).toBe(2);
  });
});
