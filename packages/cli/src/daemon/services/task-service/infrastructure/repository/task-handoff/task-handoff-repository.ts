import { and, eq } from 'drizzle-orm';

import { openTaskHandoffDatabase } from './open-database.js';
import { taskHandoffs } from './schema.js';
import type { SqliteConnection } from '../../../../../infrastructure/repository/sqlite/drizzle-client.js';

/**
 * Durable latest-handoff record for one daemon-owned role in one chatroom.
 *
 * SQLite schema (`task_handoffs`):
 * - `chatroom_id` + normalized `role` form the primary key, so each role has
 *   exactly one latest record per chatroom;
 * - `task_ids_json` stores the task ids completed by the handoff;
 * - `next_task_id` and `target_role` describe the task created for the target;
 * - `handed_off_at` is the daemon clock timestamp used for diagnostics/order.
 *
 * The repository deliberately stores only the latest handoff. Task definitions
 * and server task history remain outside this daemon-local projection.
 */
export interface TaskHandoffRecord {
  readonly chatroomId: string;
  readonly role: string;
  readonly taskIds: readonly string[];
  readonly nextTaskId?: string | undefined;
  readonly targetRole: string;
  readonly handedOffAt: number;
}

export interface TaskHandoffRepository {
  record(record: TaskHandoffRecord): Promise<void>;
  getLatest(chatroomId: string, role: string): Promise<TaskHandoffRecord | null>;
  delete(chatroomId: string, role: string): Promise<void>;
  close(): void;
}

type HandoffRow = {
  chatroomId: string;
  role: string;
  taskIdsJson: string;
  nextTaskId: string | null;
  targetRole: string;
  handedOffAt: number;
};

function normalizeRole(role: string): string {
  return role.toLowerCase();
}

function mapRow(row: HandoffRow): TaskHandoffRecord {
  const taskIds: unknown = JSON.parse(row.taskIdsJson);
  if (!Array.isArray(taskIds) || !taskIds.every((taskId) => typeof taskId === 'string')) {
    throw new Error('Invalid task handoff task_ids_json');
  }
  return {
    chatroomId: row.chatroomId,
    role: row.role,
    taskIds,
    ...(row.nextTaskId ? { nextTaskId: row.nextTaskId } : {}),
    targetRole: row.targetRole,
    handedOffAt: row.handedOffAt,
  };
}

export function createTaskHandoffRepository(dbPath: string): TaskHandoffRepository {
  const connection: SqliteConnection = openTaskHandoffDatabase(dbPath);
  const { db } = connection;
  return {
    async record(record) {
      const taskIdsJson = JSON.stringify(record.taskIds);
      const nextTaskId = record.nextTaskId ?? null;
      db.insert(taskHandoffs)
        .values({
          chatroomId: record.chatroomId,
          role: normalizeRole(record.role),
          taskIdsJson,
          nextTaskId,
          targetRole: record.targetRole,
          handedOffAt: record.handedOffAt,
        })
        .onConflictDoUpdate({
          target: [taskHandoffs.chatroomId, taskHandoffs.role],
          set: {
            taskIdsJson,
            nextTaskId,
            targetRole: record.targetRole,
            handedOffAt: record.handedOffAt,
          },
        })
        .run();
    },
    async getLatest(chatroomId, role) {
      const row = db
        .select({
          chatroomId: taskHandoffs.chatroomId,
          role: taskHandoffs.role,
          taskIdsJson: taskHandoffs.taskIdsJson,
          nextTaskId: taskHandoffs.nextTaskId,
          targetRole: taskHandoffs.targetRole,
          handedOffAt: taskHandoffs.handedOffAt,
        })
        .from(taskHandoffs)
        .where(
          and(eq(taskHandoffs.chatroomId, chatroomId), eq(taskHandoffs.role, normalizeRole(role)))
        )
        .get();
      return row ? mapRow(row) : null;
    },
    async delete(chatroomId, role) {
      db.delete(taskHandoffs)
        .where(
          and(eq(taskHandoffs.chatroomId, chatroomId), eq(taskHandoffs.role, normalizeRole(role)))
        )
        .run();
    },
    close() {
      connection.close();
    },
  };
}

/** Test/fallback implementation for compositions that do not provide SQLite. */
export function createInMemoryTaskHandoffRepository(): TaskHandoffRepository {
  const records = new Map<string, TaskHandoffRecord>();
  return {
    async record(record) {
      records.set(`${record.chatroomId}:${normalizeRole(record.role)}`, {
        ...record,
        role: normalizeRole(record.role),
        taskIds: [...record.taskIds],
      });
    },
    async getLatest(chatroomId, role) {
      return records.get(`${chatroomId}:${normalizeRole(role)}`) ?? null;
    },
    async delete(chatroomId, role) {
      records.delete(`${chatroomId}:${normalizeRole(role)}`);
    },
    close() {},
  };
}
