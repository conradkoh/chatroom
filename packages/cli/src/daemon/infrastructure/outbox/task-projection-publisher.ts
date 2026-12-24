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
import { summarizeSyncFailureError } from './lib/sync-failure-summary.js';
import type {
  TaskProjectionApplyResult,
  TaskProjectionFact,
  TaskSyncFailureReason,
  TaskSyncFailureReport,
  TaskSyncFailureState,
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
  /** Best-effort report. The publisher never awaits it and never lets it fail a send. */
  readonly reportSyncFailure?: ((report: TaskSyncFailureReport) => void) | undefined;
  /** Exact strings removed from an error summary, for example the session id or URL. */
  readonly redactSecrets?: readonly string[] | undefined;
  readonly retryDelayMs?: number | undefined;
  readonly maxRetryDelayMs?: number | undefined;
  readonly onError?: ((error: unknown) => void) | undefined;
}

/** Consecutive failed attempts for the head fact. */
interface PendingFailure {
  readonly taskId: string;
  readonly journalId: string;
  readonly sequence: number;
  readonly attempts: number;
  readonly firstFailureAt: number;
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
  let pendingFailure: PendingFailure | undefined;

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

  /** Resets the attempt tracker when the head fact is not the one that failed before. */
  const forgetPendingFailureOutside = (fact: TaskProjectionFact): void => {
    if (pendingFailure === undefined) return;
    if (
      pendingFailure.taskId === fact.taskId &&
      pendingFailure.journalId === fact.order.journalId &&
      pendingFailure.sequence === fact.order.sequence
    ) {
      return;
    }
    pendingFailure = undefined;
  };

  /** Tracks attempts for the current fact and reports it without awaiting or throwing. */
  const reportSyncFailure = (
    fact: TaskProjectionFact,
    state: TaskSyncFailureState,
    reason: TaskSyncFailureReason,
    error: string
  ): void => {
    if (deps.reportSyncFailure === undefined) return;
    const at = Date.now();
    const attempts = (pendingFailure?.attempts ?? 0) + 1;
    const firstFailureAt = pendingFailure?.firstFailureAt ?? at;
    pendingFailure = {
      taskId: fact.taskId,
      journalId: fact.order.journalId,
      sequence: fact.order.sequence,
      attempts,
      firstFailureAt,
    };
    try {
      deps.reportSyncFailure({
        taskId: fact.taskId,
        order: fact.order,
        daemonStatus: fact.status,
        state,
        reason,
        error,
        attempts,
        firstFailureAt,
        lastAttemptAt: at,
      });
    } catch (callbackError) {
      deps.onError?.(callbackError);
    }
  };

  /** Sends pending facts until the queue drains, a send retries, or the publisher stops. */
  // fallow-ignore-next-line complexity
  const drainLoop = async (): Promise<void> => {
    while (!stopped) {
      const fact = deps.repository.listPendingProjections()[0];
      if (fact === undefined) {
        retryAttempt = 0;
        pendingFailure = undefined;
        return;
      }
      forgetPendingFailureOutside(fact);
      let result: TaskProjectionApplyResult;
      try {
        result = await deps.send(fact);
      } catch (error) {
        if (stopped) return;
        if (isOutboxArgumentValidationError(error)) {
          // A fact the backend can never accept must not block later facts.
          report(error, 'quarantined');
          reportSyncFailure(
            fact,
            'failed',
            'invalid_fact',
            summarizeSyncFailureError(error, deps.redactSecrets)
          );
          deps.repository.acknowledgeProjection(fact.order);
          continue;
        }
        report(error, 'retrying');
        reportSyncFailure(
          fact,
          'retrying',
          'send_error',
          summarizeSyncFailureError(error, deps.redactSecrets)
        );
        scheduleRetry();
        return;
      }
      if (stopped) return;
      if (result === 'rejected') {
        reportSyncFailure(
          fact,
          'failed',
          'backend_rejected',
          'daemon.taskProjection.apply returned rejected'
        );
      } else if (result === 'stale') {
        reportSyncFailure(
          fact,
          'failed',
          'superseded',
          'daemon.taskProjection.apply returned stale'
        );
      }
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
