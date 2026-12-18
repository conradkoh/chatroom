// fallow-ignore-file unused-export

import {
  assignedTaskRowSchema,
  assignedTaskViewSchema,
} from '@workspace/backend/src/domain/usecase/machine/assigned-task-contract.js';
import type {
  AssignedTask as BackendAssignedTask,
  AssignedTaskView as BackendAssignedTaskView,
} from '@workspace/backend/src/domain/usecase/machine/assigned-tasks-types.js';
import { z } from 'zod';

import type {
  AssignedTask,
  AssignedTaskWithContent,
} from '../../daemon/domain/entities/assigned-task.js';

/** Wire contract for one `daemon.taskStatus.listActive` feed row. */
const activeTaskFeedSchema = z.array(assignedTaskRowSchema);

export function mapAssignedTask(row: BackendAssignedTask): AssignedTask {
  return {
    taskId: row.taskId,
    chatroomId: row.chatroomId,
    status: row.status,
    assignedTo: row.assignedTo,
    updatedAt: row.updatedAt,
    createdAt: row.createdAt,
    agentConfig: {
      role: row.agentConfig.role,
      machineId: row.agentConfig.machineId,
    },
    assignee: row.assignee,
    participant: row.participant,
    requestsNativeColdSession: row.requestsNativeColdSession,
  };
}

export function mapAssignedTaskView(row: BackendAssignedTaskView): AssignedTaskWithContent {
  return {
    ...mapAssignedTask(row),
    taskContent: row.taskContent,
    taskEnvelope: row.taskEnvelope,
    startInNewSession: row.startInNewSession,
  };
}

export function mapAssignedTaskList(rows: readonly BackendAssignedTask[]): AssignedTask[] {
  return rows.map(mapAssignedTask);
}

/** Parses one query response, naming the query in the single thrown message. */
function parseWirePayload<T>(schema: z.ZodType<T>, queryName: string, raw: unknown): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Invalid ${queryName} payload: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

/**
 * Parses one `machines.getAssignedTaskForAction` payload into a daemon task
 * with content. Throws one message that names the query and the invalid field.
 */
export function parseAssignedTaskView(raw: unknown): AssignedTaskWithContent {
  return mapAssignedTaskView(
    parseWirePayload(assignedTaskViewSchema, 'machines.getAssignedTaskForAction', raw)
  );
}

/**
 * Parses one `daemon.taskStatus.listActive` payload into daemon tasks. Throws
 * one message that names the query and the first invalid field, so a caller
 * keeps its prior read-model state instead of reconciling against bad rows.
 */
export function parseActiveTaskFeed(raw: unknown): AssignedTask[] {
  return parseWirePayload(activeTaskFeedSchema, 'daemon.taskStatus.listActive', raw).map(
    mapAssignedTask
  );
}
