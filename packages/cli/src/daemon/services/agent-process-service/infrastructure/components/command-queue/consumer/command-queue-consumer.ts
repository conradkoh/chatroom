import { randomUUID } from 'node:crypto';

import { Cause, Effect } from 'effect';

import type { CommandQueueConsumerDependencies, CommandQueueConsumerOptions } from './types.js';
import type { ReceivedCommandMessage } from '../entities/command-message.js';

const DEFAULT_POLL_INTERVAL_MS = 100;
const DEFAULT_VISIBILITY_TIMEOUT_MS = 30_000;

function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export class CommandQueueConsumer<T, TResult = unknown> {
  private running = false;
  private loopPromise: Promise<void> | undefined;
  private readonly inFlight = new Set<Promise<void>>();

  constructor(
    private readonly deps: CommandQueueConsumerDependencies<T, TResult>,
    private readonly options: CommandQueueConsumerOptions = {}
  ) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    this.loopPromise = Effect.runPromise(this.runLoopEffect());
  }

  async stop(): Promise<void> {
    this.running = false;
    await this.loopPromise;
    this.loopPromise = undefined;
    await Promise.all([...this.inFlight]);
  }

  /** Receives one batch and starts its dispatch. Does not wait for the dispatch to finish. */
  runOnce(): Promise<number> {
    return Effect.runPromise(this.receiveAndStartDispatchEffect());
  }

  private receiveAndStartDispatchEffect(): Effect.Effect<number, unknown> {
    const consumer = this;
    return Effect.gen(function* () {
      const messages = yield* Effect.tryPromise({
        try: () =>
          consumer.deps.queue.receiveMessages({
            maxNumberOfMessages: consumer.options.maxNumberOfMessages ?? 10,
            visibilityTimeoutMs:
              consumer.options.visibilityTimeoutMs ?? DEFAULT_VISIBILITY_TIMEOUT_MS,
          }),
        catch: (error) => error,
      });
      for (const message of messages) consumer.startDispatch(message);
      return messages.length;
    });
  }

  private startDispatch(message: ReceivedCommandMessage<T>): void {
    const task = Effect.runPromise(
      Effect.catchCause(this.processMessageEffect(message), (cause) =>
        this.reportErrorEffect(Cause.squash(cause), message)
      )
    );
    this.inFlight.add(task);
    void task.finally(() => this.inFlight.delete(task));
  }

  private runLoopEffect(): Effect.Effect<void> {
    const consumer = this;
    const pollForBatch = (): Promise<number> => this.runOnce();
    const sleep = this.deps.sleep ?? defaultSleep;
    const pollIntervalMs = this.options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    return Effect.gen(function* () {
      while (consumer.running) {
        const outcome = yield* Effect.tryPromise({
          try: pollForBatch,
          catch: (error) => error,
        }).pipe(Effect.result);
        if (outcome._tag === 'Failure') {
          yield* consumer.reportErrorEffect(outcome.failure);
          yield* Effect.promise(() => sleep(pollIntervalMs));
        } else if (outcome.success === 0) {
          yield* Effect.promise(() => sleep(pollIntervalMs));
        }
      }
    });
  }

  private processMessageEffect(message: ReceivedCommandMessage<T>): Effect.Effect<void> {
    const consumer = this;
    const visibilityTimeoutMs = this.options.visibilityTimeoutMs ?? DEFAULT_VISIBILITY_TIMEOUT_MS;
    const renewalIntervalMs =
      this.options.visibilityRenewalIntervalMs ?? Math.max(1, Math.floor(visibilityTimeoutMs / 2));
    return Effect.gen(function* () {
      const renewalTimer = setInterval(() => {
        void Effect.runPromise(consumer.renewVisibilityEffect(message, visibilityTimeoutMs));
      }, renewalIntervalMs);
      renewalTimer.unref?.();

      yield* consumer
        .dispatchAndNotifyEffect(message)
        .pipe(
          Effect.andThen(consumer.deleteSettledMessageEffect(message)),
          Effect.ensuring(Effect.sync(() => clearInterval(renewalTimer)))
        );
    });
  }

  private renewVisibilityEffect(
    message: ReceivedCommandMessage<T>,
    visibilityTimeoutMs: number
  ): Effect.Effect<void> {
    const consumer = this;
    return Effect.gen(function* () {
      const outcome = yield* Effect.tryPromise({
        try: () =>
          consumer.deps.queue.changeMessageVisibility(message.receiptHandle, visibilityTimeoutMs),
        catch: (error) => error,
      }).pipe(Effect.result);
      if (outcome._tag === 'Failure') {
        yield* consumer.reportErrorEffect(outcome.failure, message);
      }
    });
  }

  private dispatchAndNotifyEffect(message: ReceivedCommandMessage<T>): Effect.Effect<void> {
    const consumer = this;
    return Effect.gen(function* () {
      const outcome = yield* Effect.tryPromise({
        try: () => consumer.deps.dispatch(message),
        catch: (error) => error,
      }).pipe(Effect.result);
      if (outcome._tag === 'Success') {
        consumer.publishNotification(message, 'succeeded', undefined, outcome.success);
      } else {
        consumer.publishNotification(message, 'failed', outcome.failure);
        yield* consumer.reportErrorEffect(outcome.failure, message);
      }
    });
  }

  private deleteSettledMessageEffect(message: ReceivedCommandMessage<T>): Effect.Effect<void> {
    const consumer = this;
    // A failed command is terminal: the caller is notified and can enqueue a new
    // command. Retaining it would hold its FIFO message group's lease forever and
    // block every later command in that group.
    return Effect.gen(function* () {
      const outcome = yield* Effect.tryPromise({
        try: () => consumer.deps.queue.deleteMessage(message.receiptHandle),
        catch: (error) => error,
      }).pipe(Effect.result);
      if (outcome._tag === 'Failure') {
        yield* consumer.reportErrorEffect(outcome.failure, message);
      }
    });
  }

  private reportErrorEffect(
    error: unknown,
    message?: ReceivedCommandMessage<T>
  ): Effect.Effect<void> {
    return Effect.sync(() => this.deps.onError?.(error, message));
  }

  private publishNotification(
    message: ReceivedCommandMessage<T>,
    status: 'succeeded' | 'failed',
    error?: unknown,
    result?: TResult
  ): void {
    const operationId =
      typeof message.body === 'object' &&
      message.body !== null &&
      'operationId' in message.body &&
      typeof message.body.operationId === 'string'
        ? message.body.operationId
        : message.messageId;
    this.deps.notifier.publish({
      eventId: randomUUID(),
      operationId,
      messageId: message.messageId,
      messageGroupId: message.messageGroupId,
      body: message.body,
      status,
      completedAt: Date.now(),
      receiveCount: message.receiveCount,
      ...(error === undefined ? {} : { error }),
      ...(result === undefined ? {} : { result }),
    });
  }
}
