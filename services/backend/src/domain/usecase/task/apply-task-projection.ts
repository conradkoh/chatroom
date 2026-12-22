/**
 * Applies one daemon task projection fact.
 *
 * The daemon that owns a task publishes its status and Convex writes the task
 * row and every derived projection from that fact. The pair
 * `(journalId, sequence)` is the daemon's durable outbox order: a repeated
 * position is a duplicate, a lower sequence in the same journal is stale, and
 * a new journal starts a new generation. There are no FSM gates: the owning
 * daemon decides the transition, and this writer copies the fact.
 */
import { syncActiveTaskHeader } from './active-task-header';
import { adjustTaskCountsForTransition } from './task-counts';
import { writeMachineTaskChange } from './write-machine-task-change';
import { writeTaskStatusSignals } from './write-task-status-signals';
import type { Doc } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import type {
  TaskProjectionApplyResult,
  TaskProjectionFact,
  TaskProjectionOrder,
} from '../../entities/task-projection';
import { resolveRolePlacement } from '../agent/get-role-placement';
import { syncMessageReadModel } from '../message/message-read-model';

/** True for a non-negative integer outbox sequence. */
function isValidOrder(order: TaskProjectionOrder): boolean {
  return Number.isInteger(order.sequence) && order.sequence >= 0;
}

/**
 * Compares a fact against the position already applied to the task. Returns
 * null when the fact is the next position in the journal or a new generation.
 */
function classifyPosition(
  existing: TaskProjectionOrder | undefined,
  next: TaskProjectionOrder
): 'duplicate' | 'stale' | null {
  if (existing === undefined) return null;
  if (existing.journalId !== next.journalId) return null;
  if (existing.sequence === next.sequence) return 'duplicate';
  if (existing.sequence > next.sequence) return 'stale';
  return null;
}

/** Task fields one projection fact writes; a cleared field is an explicit undefined. */
interface TaskProjectionPatch {
  status: Doc<'chatroom_tasks'>['status'];
  updatedAt: number;
  projectionOrder: TaskProjectionOrder;
  assignedTo?: string | undefined;
  acknowledgedAt?: number | undefined;
  startedAt?: number | undefined;
  completedAt?: number | undefined;
}

/** The task fields one projection fact writes, carrying the full change. */
function buildProjectionPatch(fact: TaskProjectionFact): TaskProjectionPatch {
  const patch: TaskProjectionPatch = {
    status: fact.status,
    updatedAt: fact.occurredAt,
    projectionOrder: { journalId: fact.order.journalId, sequence: fact.order.sequence },
  };
  if (fact.assignedTo !== undefined) patch.assignedTo = fact.assignedTo;

  switch (fact.status) {
    case 'acknowledged':
      patch.acknowledgedAt = fact.acknowledgedAt ?? fact.occurredAt;
      break;
    case 'in_progress':
      patch.acknowledgedAt = fact.acknowledgedAt;
      patch.startedAt = fact.startedAt ?? fact.occurredAt;
      break;
    case 'completed':
      patch.completedAt = fact.completedAt ?? fact.occurredAt;
      break;
    case 'pending':
      patch.acknowledgedAt = undefined;
      patch.startedAt = undefined;
      break;
  }
  return patch;
}

/**
 * Copies the task link fields the fact owns onto the source message, then
 * refreshes the message read model. Absent source or already-set link is a
 * no-op.
 */
async function syncSourceMessageLink(
  ctx: MutationCtx,
  task: Doc<'chatroom_tasks'>,
  fact: TaskProjectionFact
): Promise<void> {
  if (task.sourceMessageId === undefined) return;
  const message = await ctx.db.get('chatroom_messages', task.sourceMessageId);
  if (message === null) return;

  const link: { acknowledgedAt?: number; completedAt?: number } = {};
  if (fact.status === 'acknowledged' && message.acknowledgedAt === undefined) {
    link.acknowledgedAt = fact.acknowledgedAt ?? fact.occurredAt;
  }
  if (fact.status === 'completed' && message.completedAt === undefined) {
    link.completedAt = fact.completedAt ?? fact.occurredAt;
  }
  if (link.acknowledgedAt === undefined && link.completedAt === undefined) return;

  await ctx.db.patch('chatroom_messages', task.sourceMessageId, link);
  await syncMessageReadModel(ctx, task.sourceMessageId);
}

/**
 * Applies one projection fact for the authorized machine. Idempotent and
 * monotonic per task; a fact that names another machine or an invalid order is
 * rejected without a write.
 */
export async function applyTaskProjection(
  ctx: MutationCtx,
  machineId: string,
  fact: TaskProjectionFact
): Promise<TaskProjectionApplyResult> {
  if (fact.machineId !== machineId) return 'rejected';
  if (!isValidOrder(fact.order)) return 'rejected';

  const task = await ctx.db.get('chatroom_tasks', fact.taskId);
  if (task === null) return 'task_missing';

  // Only the machine the role is placed on owns this task's status.
  const role = fact.assignedTo ?? task.assignedTo;
  if (role === undefined) return 'rejected';
  const placement = await resolveRolePlacement(ctx, { chatroomId: task.chatroomId, role });
  if (placement === null || placement.machineId !== machineId) return 'rejected';

  const position = classifyPosition(task.projectionOrder, fact.order);
  if (position !== null) return position;

  await ctx.db.patch(
    'chatroom_tasks',
    task._id,
    buildProjectionPatch(fact) as Partial<Doc<'chatroom_tasks'>>
  );
  const nextTask = await ctx.db.get('chatroom_tasks', task._id);
  if (nextTask === null) return 'task_missing';

  if (task.status !== nextTask.status) {
    await adjustTaskCountsForTransition(ctx, task.chatroomId, task.status, nextTask.status);
  }
  await syncActiveTaskHeader(ctx, nextTask);
  await writeTaskStatusSignals(ctx, nextTask);
  await syncSourceMessageLink(ctx, nextTask, fact);
  await writeMachineTaskChange(ctx, {
    previous: task,
    next: nextTask,
    origin: 'daemon_projection',
  });
  return 'applied';
}
