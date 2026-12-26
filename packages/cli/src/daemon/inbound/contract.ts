import type { ConvexClient } from 'convex/browser';

/** Use-case equivalent: one flat handler with its dependencies injected. */
export type InboundHandler<TInput> = (input: TInput) => void | Promise<void>;

/** State feeds notify synchronously; the source never awaits the handler. */
export type StateFeedHandler<TState> = (state: TState) => void;

/** Command handlers are awaited; a rejection leaves the claim unacknowledged. */
export type CommandHandler<TCommand> = (command: TCommand) => Promise<void>;

/** Pending-row handlers are drained by a source and take no transport arguments. */
export type PendingRowHandler = () => Promise<void>;

/** Server-equivalent handle: stops one running source. */
export interface InboundSourceHandle {
  stop(): void | Promise<void>;
}

/** Readiness port for sources that must not consume work before a handler exists. */
export interface InboundReadiness {
  isReady(): boolean;
  /** Calls `listener` each time readiness turns on. Returns the unsubscribe function. */
  onReady(listener: () => void): () => void;
}

/** Common Convex source dependencies: the WebSocket client and machine session identity. */
export interface InboundSourceDeps {
  wsClient: ConvexClient;
  /** Plain session id; each source brands it as `SessionId` at the Convex call boundary. */
  sessionId: string;
  machineId: string;
}
