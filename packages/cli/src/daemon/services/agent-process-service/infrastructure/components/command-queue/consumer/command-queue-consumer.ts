import { randomUUID } from 'node:crypto';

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
    this.loopPromise = this.runLoop();
  }

  async stop(): Promise<void> {
    this.running = false;
    await this.loopPromise;
    this.loopPromise = undefined;
    await Promise.all([...this.inFlight]);
  }

  /** Receives one batch and starts its dispatch. Does not wait for the dispatch to finish. */
  async runOnce(): Promise<number> {
    const messages = await this.deps.queue.receiveMessages({
      maxNumberOfMessages: this.options.maxNumberOfMessages ?? 10,
      visibilityTimeoutMs: this.options.visibilityTimeoutMs ?? DEFAULT_VISIBILITY_TIMEOUT_MS,
    });
    for (const message of messages) this.startDispatch(message);
    return messages.length;
  }

  private startDispatch(message: ReceivedCommandMessage<T>): void {
    const task = this.processMessage(message).catch((error: unknown) =>
      this.deps.onError?.(error, message)
    );
    this.inFlight.add(task);
    void task.finally(() => this.inFlight.delete(task));
  }

  private async runLoop(): Promise<void> {
    const sleep = this.deps.sleep ?? defaultSleep;
    const pollIntervalMs = this.options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    while (this.running) {
      try {
        const processed = await this.runOnce();
        if (processed === 0) await sleep(pollIntervalMs);
      } catch (error) {
        this.deps.onError?.(error);
        await sleep(pollIntervalMs);
      }
    }
  }

  private async processMessage(message: ReceivedCommandMessage<T>): Promise<void> {
    const visibilityTimeoutMs = this.options.visibilityTimeoutMs ?? DEFAULT_VISIBILITY_TIMEOUT_MS;
    const renewalIntervalMs =
      this.options.visibilityRenewalIntervalMs ?? Math.max(1, Math.floor(visibilityTimeoutMs / 2));
    const renewalTimer = setInterval(() => {
      void this.deps.queue
        .changeMessageVisibility(message.receiptHandle, visibilityTimeoutMs)
        .catch((error: unknown) => this.deps.onError?.(error, message));
    }, renewalIntervalMs);
    renewalTimer.unref?.();

    try {
      await this.dispatchAndNotify(message);
      await this.deleteSettledMessage(message);
    } finally {
      clearInterval(renewalTimer);
    }
  }

  private async dispatchAndNotify(message: ReceivedCommandMessage<T>): Promise<void> {
    try {
      const result = await this.deps.dispatch(message);
      this.publishNotification(message, 'succeeded', undefined, result);
    } catch (error) {
      this.publishNotification(message, 'failed', error);
      this.deps.onError?.(error, message);
    }
  }

  private async deleteSettledMessage(message: ReceivedCommandMessage<T>): Promise<void> {
    // A failed command is terminal: the caller is notified and can enqueue a new
    // command. Retaining it would hold its FIFO message group's lease forever and
    // block every later command in that group.
    try {
      await this.deps.queue.deleteMessage(message.receiptHandle);
    } catch (error) {
      this.deps.onError?.(error, message);
    }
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
