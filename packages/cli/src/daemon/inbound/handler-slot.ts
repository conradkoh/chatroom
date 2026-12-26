import type { InboundHandler, InboundReadiness } from './contract.js';

export interface InboundHandlerSlot<TInput> {
  /** Sets the handler and wakes readiness listeners. */
  set(handler: InboundHandler<TInput>): void;
  /** Clears the handler; sources stop consuming work. */
  clear(): void;
  /** Invokes the current handler. Throws when unset, so a source does not acknowledge. */
  dispatch(input: TInput): Promise<void>;
  /** Readiness port consumed by the source. */
  readonly readiness: InboundReadiness;
}

export function createInboundHandlerSlot<TInput>(): InboundHandlerSlot<TInput> {
  let handler: InboundHandler<TInput> | undefined;
  const readyListeners = new Set<() => void>();
  return {
    set(next) {
      handler = next;
      for (const listener of [...readyListeners]) listener();
    },
    clear() {
      handler = undefined;
    },
    async dispatch(input) {
      if (!handler) throw new Error('inbound handler is not registered; input not run');
      await handler(input);
    },
    readiness: {
      isReady: () => handler !== undefined,
      onReady(listener) {
        readyListeners.add(listener);
        return () => {
          readyListeners.delete(listener);
        };
      },
    },
  };
}
