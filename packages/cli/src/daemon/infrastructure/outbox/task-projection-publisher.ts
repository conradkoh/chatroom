/**
 * Durable task projection outbox publisher.
 *
 * The task state repository queues one projection fact per local transition.
 * This publisher drains the queue in durable order through one injected send
 * function and retries a failed send with exponential backoff. A row stays in
 * the durable store until the backend reports a terminal result, so a daemon
 * restart resends every fact the previous run did not deliver.
 */
import { isOutboxArgumentValidationError, reportOutboxFailure } from './lib/outbox-failure.js';
import { computeExponentialRetryDelayMs } from './lib/outbox-retry-backoff.js';
import type {
  TaskProjectionApplyResult,
  TaskProjectionFact,
} from '../../domain/entities/task-projection.js';
import type { TaskStateRepository } from '../inbox/task-state-repository.js';

export interface TaskProjectionPublisherDeps {
  /** The durable queue surface owned by the task state repository. */
  readonly repository: Pick<
    TaskStateRepository,
    'listPendingProjections' | 'acknowledgeProjection'
  >;
  /** Machine id used as the outbox delivery key in failure reports. */
  readonly machineId: string;
  /**
   * Sends one fact and resolves with a terminal backend result. A thrown
   * error is retryable unless it is an argument validation failure.
   */
  readonly send: (fact: TaskProjectionFact) => Promise<TaskProjectionApplyResult>;
  readonly retryDelayMs?: number | undefined;
  readonly maxRetryDelayMs?: number | undefined;
  readonly onError?: ((error: unknown) => void) | undefined;
}

export interface TaskProjectionPublisher {
  /** Schedules a flush of pending facts; safe to call after every enqueue. */
  schedule(): void;
  /** Drains pending facts now. Stops at the first retryable send failure. */
  flushNow(): Promise<void>;
  /** Stops timers; unsent rows stay durable for the next start. */
  stop(): void;
}

const DEFAULT_RETRY_DELAY_MS = 500;
const DEFAULT_MAX_RETRY_DELAY_MS = 5 * 60_000;

export function createTaskProjectionPublisher(
  deps: TaskProjectionPublisherDeps
): TaskProjectionPublisher {
  let running: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let retryAttempt = 0;

  const schedule = (delayMs: number): void => {
    if (stopped || timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      void drain();
    }, delayMs);
    timer.unref?.();
  };

  const report = (error: unknown, disposition: 'retrying' | 'quarantined'): void => {
    reportOutboxFailure({
      operation: 'task projection outbox',
      deliveryKey: deps.machineId,
      error,
      disposition,
      ...(deps.onError === undefined ? {} : { onError: deps.onError }),
    });
  };

  const scheduleRetry = (): void => {
    schedule(
      computeExponentialRetryDelayMs(
        retryAttempt++,
        deps.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS,
        deps.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS
      )
    );
  };

  /** Sends pending facts until the queue drains, a send retries, or the publisher stops. */
  // fallow-ignore-next-line complexity
  const drainLoop = async (): Promise<void> => {
    while (!stopped) {
      const fact = deps.repository.listPendingProjections()[0];
      if (fact === undefined) {
        retryAttempt = 0;
        return;
      }
      try {
        await deps.send(fact);
      } catch (error) {
        if (stopped) return;
        if (isOutboxArgumentValidationError(error)) {
          // A fact the backend can never accept must not block later facts.
          report(error, 'quarantined');
          deps.repository.acknowledgeProjection(fact.order);
          continue;
        }
        report(error, 'retrying');
        scheduleRetry();
        return;
      }
      if (stopped) return;
      deps.repository.acknowledgeProjection(fact.order);
    }
  };

  const drain = (): Promise<void> => {
    if (running) return running;
    running = drainLoop().finally(() => {
      running = undefined;
    });
    return running;
  };

  return {
    schedule: () => schedule(0),
    flushNow: async () => {
      if (stopped) return;
      if (timer) clearTimeout(timer);
      timer = undefined;
      await drain();
    },
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
    },
  };
}
