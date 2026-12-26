import { Cause, Data, Effect } from 'effect';

import type {
  CommandNotification,
  CommandNotificationFilter,
} from '../entities/command-notification.js';
import type {
  CommandNotificationListener,
  CommandNotifier,
  InMemoryCommandNotifierOptions,
} from '../interfaces/command-notifier.js';

/** A notifier listener threw or rejected while handling one notification. */
class ListenerNotificationError extends Data.TaggedError('ListenerNotificationError')<{
  readonly cause: unknown;
}> {}

function listenerFailureCause(error: unknown): unknown {
  return error instanceof ListenerNotificationError ? error.cause : error;
}

interface Subscription<T, TResult> {
  filter: CommandNotificationFilter;
  listener: CommandNotificationListener<T, TResult>;
}

function matchesFilter<T, TResult>(
  event: CommandNotification<T, TResult>,
  filter: CommandNotificationFilter
): boolean {
  return (
    (filter.messageId === undefined || filter.messageId === event.messageId) &&
    (filter.messageGroupId === undefined || filter.messageGroupId === event.messageGroupId) &&
    (filter.status === undefined || filter.status === event.status)
  );
}

/**
 * In-process SNS-like notifier.
 *
 * Listener failures are isolated from publishers and other listeners. Events
 * are intentionally not retained; subscribers must be active when published.
 */
export class InMemoryCommandNotifier<T = unknown, TResult = unknown> implements CommandNotifier<
  T,
  TResult
> {
  private readonly subscriptions = new Set<Subscription<T, TResult>>();

  constructor(private readonly options: InMemoryCommandNotifierOptions = {}) {}

  publish(event: CommandNotification<T, TResult>): void {
    const options = this.options;
    for (const subscription of [...this.subscriptions]) {
      if (!matchesFilter(event, subscription.filter)) continue;

      const invoked = Effect.runSyncExit(
        Effect.try({
          try: () => subscription.listener(event),
          catch: (cause) => new ListenerNotificationError({ cause }),
        })
      );
      if (invoked._tag === 'Failure') {
        options.onListenerError?.(listenerFailureCause(Cause.squash(invoked.cause)));
        continue;
      }

      const pending = invoked.value;
      if (pending === undefined) continue;
      void Effect.runPromise(
        Effect.gen(function* () {
          const settled = yield* Effect.tryPromise({
            try: () => Promise.resolve(pending),
            catch: (cause) => new ListenerNotificationError({ cause }),
          }).pipe(Effect.result);
          if (settled._tag === 'Failure') {
            options.onListenerError?.(listenerFailureCause(settled.failure));
          }
        })
      );
    }
  }

  subscribe(
    filter: CommandNotificationFilter,
    listener: CommandNotificationListener<T, TResult>
  ): () => void {
    const subscription: Subscription<T, TResult> = { filter, listener };
    this.subscriptions.add(subscription);
    return () => this.subscriptions.delete(subscription);
  }
}
