import type { ConvexClient } from 'convex/browser';
import { getFunctionName } from 'convex/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createPendingRowHandlerSlots,
  startAllInboundSources,
  type InboundRegistryDeps,
} from './inbound-registry.js';
import { api } from '../../api.js';
import type { CommandInboundEvent } from '../domain/entities/claimed-machine-command.js';
import { createInboundHandlerSlot, type InboundHandlerSlot } from '../inbound/handler-slot.js';
import { createWorkspaceMembershipFeed } from '../inbound/state-feed/workspace-membership-feed.js';

const CLAIM = {
  commandId: 'cmd-start',
  machineId: 'machine-test',
  type: 'agent.requestStart' as const,
  chatroomId: 'room-1',
  role: 'planner',
  workingDir: '/workspace/a',
  deadline: Date.now() + 120_000,
  timestamp: Date.now(),
};
const tick = () => new Promise((r) => setTimeout(r, 0));

/** Convex port fake: `claimNextBatch` returns queued claims; every other call returns null. */
function createWsClient(claims: unknown[], onClaimNext?: () => void) {
  const mutation = vi.fn(async (ref: unknown, args?: { limit?: number }) => {
    if (
      getFunctionName(ref as never) ===
      getFunctionName(api.daemon.machineCommandInbox.claimNextBatch)
    ) {
      onClaimNext?.();
      return claims.splice(0, args?.limit ?? 1);
    }
    return null;
  });
  const wsClient = {
    onUpdate: vi.fn(() => vi.fn()),
    mutation,
    query: vi.fn(async () => null),
  } as unknown as ConvexClient;
  return { wsClient, mutation };
}

const countCalls = (mutation: ReturnType<typeof vi.fn>, ref: unknown) =>
  mutation.mock.calls.filter(([c]) => getFunctionName(c as never) === getFunctionName(ref as never))
    .length;

// Other inbound sources in startAllInboundSources need the deps shape; their slot handlers are unset.
function deps(
  wsClient: ConvexClient,
  commandHandlerSlot: InboundHandlerSlot<CommandInboundEvent>
): InboundRegistryDeps {
  return {
    wsClient,
    workspaceMembershipFeed: createWorkspaceMembershipFeed({
      wsClient,
      sessionId: 'session-test',
      machineId: 'machine-test',
    }),
    sessionId: 'session-test',
    machineId: 'machine-test',
    commandHandlerSlot,
    pendingRowSlots: createPendingRowHandlerSlots(),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('machine command readiness through startAllInboundSources', () => {
  it('holds a queued start command until the handler is set, then runs and acknowledges it', async () => {
    const slot = createInboundHandlerSlot<CommandInboundEvent>();
    const { wsClient, mutation } = createWsClient([CLAIM]);
    const handler = vi.fn(async () => {});
    const registry = startAllInboundSources(deps(wsClient, slot)); // no handler yet
    await tick();
    expect(handler).not.toHaveBeenCalled();
    expect(countCalls(mutation, api.daemon.machineCommandInbox.acknowledge)).toBe(0);
    expect(countCalls(mutation, api.daemon.machineCommandInbox.claimNextBatch)).toBe(0);

    slot.set(handler);
    await tick();
    expect(handler).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'command.received', commandId: 'cmd-start' })
    );
    expect(countCalls(mutation, api.daemon.machineCommandInbox.acknowledge)).toBe(1);
    await registry.stopAll();
  });

  it('leaves a claim unacknowledged when the handler is cleared between claim and dispatch', async () => {
    // Simulates shutdown racing a claim: the handler is cleared while claimNextBatch is resolving.
    const slot = createInboundHandlerSlot<CommandInboundEvent>();
    const { wsClient, mutation } = createWsClient([CLAIM], () => slot.clear());
    const handler = vi.fn(async () => {});
    slot.set(handler);
    const registry = startAllInboundSources(deps(wsClient, slot));
    await tick();
    expect(handler).not.toHaveBeenCalled();
    expect(countCalls(mutation, api.daemon.machineCommandInbox.claimNextBatch)).toBe(1);
    expect(countCalls(mutation, api.daemon.machineCommandInbox.acknowledge)).toBe(0);
    await registry.stopAll();
  });

  it('does not acknowledge agent.stop when no agent.stop handler is wired', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const STOP_CLAIM = { ...CLAIM, commandId: 'cmd-stop', type: 'agent.stop' as const };
    const slot = createInboundHandlerSlot<CommandInboundEvent>();
    const { wsClient, mutation } = createWsClient([STOP_CLAIM]);
    const handler = vi.fn(async () => {});
    slot.set(handler);
    const registry = startAllInboundSources(deps(wsClient, slot)); // deps() has no onAgentStopCommand
    await tick();
    expect(handler).not.toHaveBeenCalled();
    // A short batch stops the drain loop, so the claim count is not fixed at one.
    expect(
      countCalls(mutation, api.daemon.machineCommandInbox.claimNextBatch)
    ).toBeGreaterThanOrEqual(1);
    expect(countCalls(mutation, api.daemon.machineCommandInbox.acknowledge)).toBe(0);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('cmd-stop failed'));
    await registry.stopAll();
  });
});
