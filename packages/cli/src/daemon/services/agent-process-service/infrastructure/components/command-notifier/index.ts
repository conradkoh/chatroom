import { InMemoryCommandNotifier } from './infra/in-memory-command-notifier.js';
import type {
  CommandNotifier,
  InMemoryCommandNotifierOptions,
} from './interfaces/command-notifier.js';

/** Constructs the default in-memory command notifier. */
export function createCommandNotifier<T = unknown, TResult = unknown>(
  options: InMemoryCommandNotifierOptions = {}
): CommandNotifier<T, TResult> {
  return new InMemoryCommandNotifier<T, TResult>(options);
}

export { InMemoryCommandNotifier } from './infra/in-memory-command-notifier.js';
export type {
  CommandNotification,
  CommandNotificationFilter,
  CommandNotificationStatus,
} from './entities/command-notification.js';
export type {
  CommandNotificationErrorHandler,
  CommandNotificationListener,
  CommandNotifier,
  InMemoryCommandNotifierOptions,
} from './interfaces/command-notifier.js';
