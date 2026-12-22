import type { ConvexClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { api } from '../../../api.js';
import { parseActiveTaskFeed } from '../../../infrastructure/mappers/map-assigned-task-view.js';
import type { AssignedTask } from '../../domain/entities/assigned-task.js';
import type { StateFeedHandler } from '../contract.js';
import {
  startConvexSubscription,
  type ConvexSubscriptionDef,
} from '../core/convex-subscription.js';
import { createNotificationChannel } from '../core/notification-channel.js';
import type { SyncStopHandle, Unsubscribe } from '../core/types.js';

/** One accepted snapshot of the machine's active task statuses. */
export type TaskStatusFeedNotification = {
  readonly kind: 'snapshot';
  readonly tasks: readonly AssignedTask[];
};

export type TaskStatusFeedListener = StateFeedHandler<TaskStatusFeedNotification>;

/**
 * Service-facing port of the task-status feed. The first listener starts the
 * Convex watch and the last unsubscribe stops it. No listener backfill exists.
 */
export interface TaskStatusFeed {
  subscribe(listener: TaskStatusFeedListener): Unsubscribe;
}

export interface TaskStatusFeedDeps {
  readonly wsClient: ConvexClient;
  readonly sessionId: string;
  readonly machineId: string;
}

/** Rejects malformed rows; `startConvexSubscription` logs the throw and publishes nothing. */
export function parseTaskStatusSnapshot(raw: unknown): readonly AssignedTask[] {
  return parseActiveTaskFeed(raw);
}

/** Whole-feed snapshot identity. A row reorder re-notifies; TaskService ignores row order. */
export function taskStatusSnapshotKey(tasks: readonly AssignedTask[]): string {
  return JSON.stringify(tasks);
}

export function createTaskStatusFeed(deps: TaskStatusFeedDeps): TaskStatusFeed {
  const channel = createNotificationChannel<TaskStatusFeedNotification>('task-status');
  const def: ConvexSubscriptionDef<readonly AssignedTask[]> = {
    name: 'task-status',
    query: api.daemon.taskStatus.listActive,
    args: { sessionId: deps.sessionId as SessionId, machineId: deps.machineId },
    parse: parseTaskStatusSnapshot,
    snapshotKey: taskStatusSnapshotKey,
  };
  let subscription: SyncStopHandle | undefined;

  return {
    subscribe(listener) {
      const unsubscribe = channel.subscribe(listener);
      if (!subscription) {
        subscription = startConvexSubscription({
          wsClient: deps.wsClient,
          def,
          onPayload: (tasks) => channel.publish({ kind: 'snapshot', tasks }),
        });
      }
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        unsubscribe();
        if (channel.listenerCount() === 0) {
          subscription?.stop();
          subscription = undefined;
        }
      };
    },
  };
}
