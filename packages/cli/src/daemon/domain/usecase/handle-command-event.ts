import type { CommandInboundEvent } from '../entities/claimed-machine-command.js';

export interface HandleCommandEventDeps {
  dispatchInbound: (event: CommandInboundEvent) => Promise<void>;
}

export async function handleCommandEvent(
  deps: HandleCommandEventDeps,
  event: CommandInboundEvent
): Promise<void> {
  await deps.dispatchInbound(event);
}
