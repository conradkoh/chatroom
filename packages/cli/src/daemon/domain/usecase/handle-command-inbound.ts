import type { CommandInboundEvent } from '../entities/claimed-machine-command.js';

export type { CommandInboundEvent };

export type HandleCommandInboundDeps = {
  deliverInbound?: ((event: CommandInboundEvent) => Promise<void>) | undefined;
};

export async function handleCommandInbound(
  deps: HandleCommandInboundDeps,
  event: CommandInboundEvent
): Promise<void> {
  if (deps.deliverInbound) {
    await deps.deliverInbound(event);
  }
}
