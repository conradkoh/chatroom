import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { and, eq, sql } from 'drizzle-orm';
import type { NodeSQLiteDatabase } from 'drizzle-orm/node-sqlite';
import { z } from 'zod';

import { TASK_STATE_MIGRATIONS, taskStateTasks, taskStateTombstones } from './schema.js';
import { normalizeTaskRole } from '../../../../../infrastructure/inbox/task-state-repository.js';
import {
  createDrizzleClient,
  type SqliteConnection,
} from '../../../../../infrastructure/repository/sqlite/drizzle-client.js';

/** One stored row that holds a status the active-only task table rejects. */
const storedTerminalRowSchema = z.object({
  status: z.enum(['completed', 'closed']),
  updatedAt: z.number(),
});

/**
 * Repairs rows written before the active-only store guard. A stored terminal
 * row is deleted and its tombstone is raised to its stored revision. Other
 * invalid rows stay for the read path to reject.
 */
function repairStoredTerminalRows(db: NodeSQLiteDatabase): void {
  const rows = db
    .select({
      taskId: taskStateTasks.taskId,
      role: taskStateTasks.role,
      taskJson: taskStateTasks.taskJson,
    })
    .from(taskStateTasks)
    .all();
  for (const row of rows) {
    let raw: unknown;
    try {
      raw = JSON.parse(row.taskJson);
    } catch {
      continue;
    }
    const parsed = storedTerminalRowSchema.safeParse(raw);
    if (!parsed.success) continue;
    db.delete(taskStateTasks)
      .where(and(eq(taskStateTasks.taskId, row.taskId), eq(taskStateTasks.role, row.role)))
      .run();
    db.insert(taskStateTombstones)
      .values({
        taskKey: `${row.taskId}:${normalizeTaskRole(row.role)}`,
        terminalUpdatedAt: parsed.data.updatedAt,
      })
      .onConflictDoUpdate({
        target: taskStateTombstones.taskKey,
        set: {
          terminalUpdatedAt: sql`MAX(${taskStateTombstones.terminalUpdatedAt}, excluded.terminal_updated_at)`,
        },
      })
      .run();
  }
}

export function openTaskStateDatabase(dbPath: string): SqliteConnection {
  mkdirSync(dirname(dbPath), { recursive: true });
  const client = new DatabaseSync(dbPath);
  for (const migration of TASK_STATE_MIGRATIONS) client.exec(migration);
  const db = createDrizzleClient(client);
  repairStoredTerminalRows(db);
  return { client, db, close: () => client.close() };
}
