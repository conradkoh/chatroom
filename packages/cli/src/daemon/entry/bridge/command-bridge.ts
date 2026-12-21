import { handleCommandEvent } from '../../domain/usecase/handle-command-event.js';
import type {
  CommandInboundEvent,
  HandleCommandInboundDeps,
} from '../../domain/usecase/handle-command-inbound.js';
import type { InboundHandlerSlot } from '../../inbound/handler-slot.js';

export function createCommandRouterDeps(
  commandHandlerSlot: InboundHandlerSlot<CommandInboundEvent>
): HandleCommandInboundDeps {
  return {
    deliverInbound: async (event) => {
      await handleCommandEvent(
        { dispatchInbound: (inbound) => commandHandlerSlot.dispatch(inbound) },
        event
      );
    },
  };
}
