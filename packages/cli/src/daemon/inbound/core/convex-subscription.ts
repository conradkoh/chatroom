import type { ConvexClient } from 'convex/browser';
import type { FunctionReference } from 'convex/server';

import type { InboundSourceHandle } from '../contract.js';
import { createSnapshotGate } from './snapshot-gate.js';
import type { ConvexPayloadParser } from './types.js';

export interface ConvexSubscriptionDef<TPayload> {
  /** Stable label for logs and tests, for example `task-status`. */
  readonly name: string;
  /** Public Convex query to watch. */
  readonly query: FunctionReference<'query'>;
  /** Query arguments for this machine session. */
  readonly args: Record<string, unknown>;
  /** Wire normalization. A throw or null rejects the payload and keeps prior state. */
  readonly parse: ConvexPayloadParser<TPayload>;
  /** Optional identity of a snapshot; identical consecutive keys are not re-emitted. */
  readonly snapshotKey?: ((payload: TPayload) => string) | undefined;
}

export interface StartConvexSubscriptionOptions<TPayload> {
  readonly wsClient: Pick<ConvexClient, 'onUpdate'>;
  readonly def: ConvexSubscriptionDef<TPayload>;
  /** Receives each accepted payload synchronously. It must not block. */
  readonly onPayload: (payload: TPayload) => void;
  /** Optional error sink; defaults to one console.warn per error. */
  readonly onError?: ((error: unknown) => void) | undefined;
}

export function startConvexSubscription<TPayload>(
  options: StartConvexSubscriptionOptions<TPayload>
): InboundSourceHandle {
  const { wsClient, def, onPayload } = options;
  const warn =
    options.onError ??
    ((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[inbound:${def.name}] subscription error: ${message}`);
    });
  const gate = def.snapshotKey ? createSnapshotGate(def.snapshotKey) : undefined;
  let stopped = false;

  const unsubscribe = wsClient.onUpdate(
    def.query,
    def.args,
    (raw: unknown) => {
      if (stopped) return;
      try {
        const parsed = def.parse(raw);
        if (parsed === null) return;
        if (gate && !gate.accept(parsed)) return;
        onPayload(parsed);
      } catch (error) {
        warn(error);
      }
    },
    (error: Error) => {
      if (!stopped) warn(error);
    }
  );

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      unsubscribe();
    },
  };
}
