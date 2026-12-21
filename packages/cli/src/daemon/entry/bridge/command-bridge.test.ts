import { describe, expect, it, vi } from 'vitest';

import { createCommandRouterDeps } from './command-bridge.js';
import type { CommandInboundEvent } from '../../domain/entities/claimed-machine-command.js';
import { createInboundHandlerSlot } from '../../inbound/handler-slot.js';

const COMMAND_RECEIVED: CommandInboundEvent = {
  type: 'command.received',
  commandId: 'cmd_1',
  claimedCommand: {
    commandId: 'cmd_1',
    machineId: 'm',
    deadline: 2_000,
    timestamp: 1_000,
    type: 'daemon.ping',
  },
};

const COMMAND_RUN_UPDATED: CommandInboundEvent = {
  type: 'command-run.updated',
  runId: 'run_1',
};

describe('createCommandRouterDeps', () => {
  it('dispatches command.received and command-run.updated through the injected slot', async () => {
    const slot = createInboundHandlerSlot<CommandInboundEvent>();
    const handler = vi.fn(async () => {});
    slot.set(handler);
    const deliverInbound = createCommandRouterDeps(slot).deliverInbound!;

    await deliverInbound(COMMAND_RECEIVED);
    await deliverInbound(COMMAND_RUN_UPDATED);

    expect(handler).toHaveBeenNthCalledWith(1, COMMAND_RECEIVED);
    expect(handler).toHaveBeenNthCalledWith(2, COMMAND_RUN_UPDATED);
  });

  it('rejects when the slot has no handler, so the claim stays unacknowledged', async () => {
    const slot = createInboundHandlerSlot<CommandInboundEvent>();
    const deliverInbound = createCommandRouterDeps(slot).deliverInbound!;

    await expect(deliverInbound(COMMAND_RUN_UPDATED)).rejects.toThrow(/not registered/);
  });

  it('propagates a handler rejection to the caller', async () => {
    const slot = createInboundHandlerSlot<CommandInboundEvent>();
    slot.set(async () => {
      throw new Error('handler boom');
    });
    const deliverInbound = createCommandRouterDeps(slot).deliverInbound!;

    await expect(deliverInbound(COMMAND_RUN_UPDATED)).rejects.toThrow('handler boom');
  });
});
