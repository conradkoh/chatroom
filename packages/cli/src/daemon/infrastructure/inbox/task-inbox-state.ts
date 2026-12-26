// fallow-ignore-file unused-class-member
import type { ChatroomRole } from '@workspace/shared/domain/chatroom-role';

import {
  createInMemoryTaskStateRepository,
  type TaskStateApplicationResult,
  type TaskStateRepository,
} from './task-state-repository.js';
import type { AssignedTask } from '../../domain/entities/assigned-task.js';

export type { TaskStateApplicationResult } from './task-state-repository.js';

/**
 * Task read model owned by the daemon task service.
 *
 * The task service is the only component that mutates this state. All state
 * lives in the injected repository: the daemon injects the durable SQLite
 * store, and tests use the in-memory default. Consumers such as idle delivery
 * read from the `TaskInboxStateReader` view instead of querying the backend.
 */
export class TaskInboxState {
  constructor(
    private readonly repository: TaskStateRepository = createInMemoryTaskStateRepository()
  ) {}

  replace(tasks: readonly AssignedTask[]): void {
    this.repository.replace(tasks);
  }

  /** Clears the stream-fed mirror rows that have no pending sync for a stream rebind. */
  clearStreamState(): void {
    this.repository.clearStreamState();
  }

  listForRole(chatroomId: string, role: ChatroomRole): AssignedTask[] {
    return this.repository.listForRole(chatroomId, role);
  }

  /** Whether the initial inbox state has been loaded successfully. */
  isInitialized(): boolean {
    return this.repository.isInitialized();
  }

  getForRole(chatroomId: string, role: ChatroomRole, taskId: string): AssignedTask | null {
    return this.repository.getForRole(chatroomId, role, taskId);
  }

  listAll(): AssignedTask[] {
    return this.repository.listAll();
  }

  upsert(tasks: readonly AssignedTask[]): TaskStateApplicationResult {
    let result: TaskStateApplicationResult = 'applied';
    for (const task of tasks) {
      const outcome = this.repository.upsert(task);
      if (outcome !== 'applied') result = outcome;
    }
    return result;
  }

  /** Reconciles authoritative task statuses and removes tasks no longer active. */
  reconcileStatuses(tasks: readonly AssignedTask[]): void {
    this.repository.reconcileStatuses(tasks);
  }

  /**
   * Removes every entry for one (chatroom, role). Completed rows are removed
   * too; normal pruning keeps them until their sync confirms.
   */
  clearRole(chatroomId: string, role: ChatroomRole): void {
    this.repository.clearRole(chatroomId, role);
  }

  /**
   * Replaces one (chatroom, role)'s entries with an authoritative backend
   * snapshot. Active entries absent from the feed are removed.
   */
  replaceRole(chatroomId: string, role: ChatroomRole, tasks: readonly AssignedTask[]): void {
    this.repository.replaceRole(chatroomId, role, tasks);
  }

  remove(chatroomId: string, role: string, taskId: string): boolean {
    return this.repository.remove(chatroomId, role, taskId);
  }

  /** Deletes completed rows that have no pending projection sync. */
  pruneSyncedCompleted(): number {
    return this.repository.pruneSyncedCompleted();
  }

  /**
   * Patches the status of an existing inbox task after a backend-confirmed
   * transition. Never creates a task; returns false when no matching task
   * exists. Call only after the backend mutation resolves — the
   * backend row is authoritative, this cache is not.
   *
   * The patch is monotonic: a stale response (strictly older `updatedAt`)
   * never regresses a newer locally applied state, and an equal-timestamp
   * terminal (`completed`) task is never regressed to a non-terminal
   * status. Returning false is sufficient; callers do not retry.
   */
  markStatus(
    chatroomId: string,
    role: ChatroomRole,
    taskId: string,
    status: AssignedTask['status'],
    updatedAt: number
  ): boolean {
    return this.repository.markStatus(chatroomId, role, taskId, status, updatedAt);
  }
}

/** Read-only view exposed to services that consume task notifications. */
export interface TaskInboxStateReader {
  listForRole(chatroomId: string, role: ChatroomRole): readonly AssignedTask[];
  listAll(): readonly AssignedTask[];
  isInitialized(): boolean;
  getForRole(chatroomId: string, role: ChatroomRole, taskId: string): AssignedTask | null;
}
