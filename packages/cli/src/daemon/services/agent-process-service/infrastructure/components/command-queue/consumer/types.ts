import type { CommandNotifier } from '../../command-notifier/index.js';
import type { ReceivedCommandMessage } from '../entities/command-message.js';
import type { CommandQueue, ReceiveCommandMessagesOptions } from '../interfaces/command-queue.js';

export interface CommandQueueConsumerDependencies<T, TResult = unknown> {
  queue: CommandQueue<T>;
  dispatch(message: ReceivedCommandMessage<T>): Promise<TResult | undefined>;
  notifier: CommandNotifier<T, TResult>;
  sleep?(milliseconds: number): Promise<void>;
  onError?(error: unknown, message?: ReceivedCommandMessage<T>): void;
}

export interface CommandQueueConsumerOptions extends ReceiveCommandMessagesOptions {
  pollIntervalMs?: number;
  visibilityRenewalIntervalMs?: number;
}
