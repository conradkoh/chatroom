/**
 * Applies one daemon task projection fact.
 *
 * The daemon that owns a task publishes its status and Convex writes the task
 * row and every derived projection from that fact. The pair
 * `(journalId, sequence)` is the daemon's durable outbox order: a repeated
 * position is a duplicate, a lower sequence in the same journal is stale, and
 * a new journal starts a new generation. There are no FSM gates: the owning
 * daemon decides the transition, and this writer copies the fact.
 *
 * Projection facts move active tasks only. Terminal and legacy statuses are
 * absorbing: a legacy completion wins over any later projection fact, and the
 * fact returns `stale` without a write.
 */
import { syncActiveTaskHeader } from './active-task-header';
import { getChatroomQueueState } from './chatroom-queue-state';
import { adjustTaskCountsForTransition } from './task-counts';
import { writeMachineTaskChange } from './write-machine-task-change';
import { writeTaskStatusSignals } from './write-task-status-signals';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import { ACTIVE_TASK_STATUSES } from '../../entities/task';
import type {
  TaskProjectionApplyResult,
  TaskProjectionFact,
  TaskProjectionOrder,
  TaskProjectionStatus,
} from '../../entities/task-projection';
import { resolveRolePlacement } from '../agent/get-role-placement';
import { flagUnreadHandoffIfPending } from '../chatroom/unread-status';
import { syncMessageReadModel } from '../message/message-read-model';

/** True for a non-negative integer outbox sequence. */
function isValidOrder(order: TaskProjectionOrder): boolean {
  return Number.isInteger(order.sequence) && order.sequence >= 0;
}

/** True when the persisted position belongs to the fact's journal. */
function sameJournal(
  existing: TaskProjectionOrder | undefined,
  next: TaskProjectionOrder
): existing is TaskProjectionOrder {
  return existing !== undefined && existing.journalId === next.journalId;
}

/**
 * Compares a fact against the position already applied to the task. Returns
 * null when the fact is the next position in the journal or a new generation.
 */
function classifyPosition(
  existing: TaskProjectionOrder | undefined,
  next: TaskProjectionOrder
): 'duplicate' | 'stale' | null {
  if (!sameJournal(existing, next)) return null;
  if (existing.sequence === next.sequence) return 'duplicate';
  return existing.sequence > next.sequence ? 'stale' : null;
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
// fallow-ignore-next-line complexity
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
      // A start carries no acknowledgement change, so an absent field keeps the
      // acknowledgement the task already holds.
      if (fact.acknowledgedAt !== undefined) patch.acknowledgedAt = fact.acknowledgedAt;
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

/** Source-message link field a projection status owns, if any. */
function messageLinkField(status: TaskProjectionStatus): 'acknowledgedAt' | 'completedAt' | null {
  if (status === 'acknowledged') return 'acknowledgedAt';
  if (status === 'completed') return 'completedAt';
  return null;
}

/** Timestamp one projection fact records for its message link field. */
function linkTimestamp(fact: TaskProjectionFact, field: 'acknowledgedAt' | 'completedAt'): number {
  const explicit = field === 'acknowledgedAt' ? fact.acknowledgedAt : fact.completedAt;
  return explicit ?? fact.occurredAt;
}

/** The source message and link field a fact targets, or null when it has none. */
function messageLinkTarget(
  task: Doc<'chatroom_tasks'>,
  field: 'acknowledgedAt' | 'completedAt' | null
): { messageId: Id<'chatroom_messages'>; field: 'acknowledgedAt' | 'completedAt' } | null {
  if (field === null) return null;
  const messageId = task.sourceMessageId;
  return messageId === undefined ? null : { messageId, field };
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
  const target = messageLinkTarget(task, messageLinkField(fact.status));
  if (target === null) return;

  const message = await ctx.db.get('chatroom_messages', target.messageId);
  if (message === null || message[target.field] !== undefined) return;

  await ctx.db.patch('chatroom_messages', target.messageId, {
    [target.field]: linkTimestamp(fact, target.field),
  });
  await syncMessageReadModel(ctx, target.messageId);
}

/**
 * True when the authorized machine owns the task's current role placement or
 * the role a projection fact reassigns it to. A team-switch reassignment is
 * emitted by the machine that owns the task before the new entry point has a
 * placement.
 */
async function ownsTask(
  ctx: MutationCtx,
  machineId: string,
  fact: TaskProjectionFact,
  task: Doc<'chatroom_tasks'>
): Promise<boolean> {
  const currentRole = task.assignedTo;
  if (currentRole !== undefined) {
    const current = await resolveRolePlacement(ctx, {
      chatroomId: task.chatroomId,
      role: currentRole,
    });
    if (current?.machineId === machineId) return true;
  }
  const targetRole = fact.assignedTo ?? currentRole;
  if (targetRole === undefined) return false;
  const target = await resolveRolePlacement(ctx, {
    chatroomId: task.chatroomId,
    role: targetRole,
  });
  return target?.machineId === machineId;
}

/** Rewrites the derived projections for one already-patched task row. */
async function writeProjectionEffects(
  ctx: MutationCtx,
  previous: Doc<'chatroom_tasks'>,
  next: Doc<'chatroom_tasks'>,
  fact: TaskProjectionFact
): Promise<void> {
  if (previous.status !== next.status) {
    await adjustTaskCountsForTransition(ctx, previous.chatroomId, previous.status, next.status);
  }
  await syncActiveTaskHeader(ctx, next);
  await writeTaskStatusSignals(ctx, next);
  await syncSourceMessageLink(ctx, next, fact);
  await writeMachineTaskChange(ctx, {
    previous,
    next,
    origin: 'daemon_projection',
  });
}

/** Clears the recorded sync failure when the fact proves the row is in sync. */
async function clearSyncFailureOnAccepted(
  ctx: MutationCtx,
  task: Doc<'chatroom_tasks'>
): Promise<void> {
  if (task.syncFailure === undefined) return;
  await ctx.db.patch('chatroom_tasks', task._id, { syncFailure: undefined });
}

/**
 * Turns a pending handoff-to-user notification into an unread handoff flag when
 * the completion leaves no active task and no queued message.
 */
async function flagHandoffIfQueueEmpty(
  ctx: MutationCtx,
  chatroomId: Id<'chatroom_rooms'>
): Promise<void> {
  const room = await ctx.db.get('chatroom_rooms', chatroomId);
  if (room === null) return;
  const { isWorkQueueEmpty } = await getChatroomQueueState(ctx, chatroomId);
  if (!isWorkQueueEmpty) return;
  await flagUnreadHandoffIfPending(ctx, chatroomId, room.ownerId);
}

/**
 * Applies one projection fact for the authorized machine. Idempotent and
 * monotonic per task; a fact that names another machine or an invalid order is
 * rejected without a write.
 */
// fallow-ignore-next-line complexity
export async function applyTaskProjection(
  ctx: MutationCtx,
  machineId: string,
  fact: TaskProjectionFact
): Promise<TaskProjectionApplyResult> {
  if (fact.machineId !== machineId) return 'rejected';
  if (!isValidOrder(fact.order)) return 'rejected';

  const task = await ctx.db.get('chatroom_tasks', fact.taskId);
  if (task === null) return 'task_missing';
  if (!(await ownsTask(ctx, machineId, fact, task))) return 'rejected';

  const position = classifyPosition(task.projectionOrder, fact.order);
  if (position === 'duplicate') {
    await clearSyncFailureOnAccepted(ctx, task);
    return 'duplicate';
  }
  if (position === 'stale') {
    if (task.status === fact.status) await clearSyncFailureOnAccepted(ctx, task);
    return 'stale';
  }

  // Projection facts move active tasks only. Terminal and legacy statuses are
  // absorbing: a completed task wins over any later projection fact.
  if (!ACTIVE_TASK_STATUSES.has(task.status)) {
    if (task.status === fact.status) await clearSyncFailureOnAccepted(ctx, task);
    return 'stale';
  }

  await ctx.db.patch('chatroom_tasks', task._id, {
    ...buildProjectionPatch(fact),
    syncFailure: undefined,
  });
  const nextTask = await ctx.db.get('chatroom_tasks', task._id);
  if (nextTask === null) return 'task_missing';

  await writeProjectionEffects(ctx, task, nextTask, fact);
  if (fact.status === 'completed') {
    await flagHandoffIfQueueEmpty(ctx, nextTask.chatroomId);
  }
  return 'applied';
}
