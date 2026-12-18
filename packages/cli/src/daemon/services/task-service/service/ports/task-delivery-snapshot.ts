import type { NativeDeliveryPromptRecordHint } from './native-task-delivery.js';
import type { AssignedTaskWithContent } from '../../../../domain/entities/assigned-task.js';

/**
 * Derived target delivery data staged by the authoritative handoff mutation.
 * Never authoritative for task existence or ownership: expiry, eviction and
 * Convex fallback keep the existing delivery path safe.
 */
export interface TaskDeliverySnapshot {
  readonly task: AssignedTaskWithContent;
  readonly prompt: {
    fullCliOutput: string;
    promptRecord?: NativeDeliveryPromptRecordHint | undefined;
  };
  readonly stagedAt: number;
}

export interface TaskDeliverySnapshotStats {
  readonly hits: number;
  readonly misses: number;
  readonly evictions: number;
  readonly size: number;
}

export interface TaskDeliverySnapshotStore {
  put(args: {
    chatroomId: string;
    role: string;
    taskId: string;
    snapshot: TaskDeliverySnapshot;
  }): void;
  /**
   * Reads a live snapshot without consuming it. The task and prompt reads of
   * one delivery both hit the same entry; eviction and the TTL end its life.
   */
  get(args: { chatroomId: string; role: string; taskId: string }): TaskDeliverySnapshot | undefined;
  /** Reads a live snapshot without changing hit/miss stats or recency. */
  peek(args: {
    chatroomId: string;
    role: string;
    taskId: string;
  }): TaskDeliverySnapshot | undefined;
  evict(args: { chatroomId: string; role: string; taskId: string }): void;
  /** Evicts every staged snapshot for one role. */
  evictRole(args: { chatroomId: string; role: string }): void;
  /** Number of staged snapshots held for one role. */
  countForRole(args: { chatroomId: string; role: string }): number;
  stats(): TaskDeliverySnapshotStats;
}
