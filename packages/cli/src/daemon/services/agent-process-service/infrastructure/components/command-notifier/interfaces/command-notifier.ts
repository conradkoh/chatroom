import type {
  CommandNotification,
  CommandNotificationFilter,
} from '../entities/command-notification.js';

export type CommandNotificationListener<T, TResult = unknown> = (
  event: CommandNotification<T, TResult>
) => void | Promise<void>;
export type CommandNotificationErrorHandler = (error: unknown) => void;

export interface CommandNotifier<T = unknown, TResult = unknown> {
  publish(event: CommandNotification<T, TResult>): void;
  subscribe(
    filter: CommandNotificationFilter,
    listener: CommandNotificationListener<T, TResult>
  ): () => void;
}

export interface InMemoryCommandNotifierOptions {
  onListenerError?: CommandNotificationErrorHandler;
}
