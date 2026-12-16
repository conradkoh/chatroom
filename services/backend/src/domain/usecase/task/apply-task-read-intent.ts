/**
 * Apply the daemon's durable task read intent.
 *
 * The intent carries the backend revision the daemon observed. Apply it only
 * when the task still has that revision, and resolve business skips instead of
 * throwing so outbox delivery completes without retrying forever.
 */

import { transitionTask } from './transition-task';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import type { TaskReadFact } from '../../../../convex/validators/agent_lifecycle_fact';
import { getLastSentLaunchRequestForRole } from '../agent/get-last-sent-launch-request';
import { isActiveTeamMemberRole } from '../team/active-team-structure';

export type TaskReadIntentSkipReason =
  | 'role_not_in_team'
  | 'task_not_found'
  | 'chatroom_mismatch'
  | 'assigned_elsewhere'
  | 'not_configured'
  | 'task_terminal'
  | 'status_not_startable'
  | 'stale_revision';

export type ApplyTaskReadIntentOutcome =
  | { kind: 'applied' }
  | { kind: 'already_in_progress' }
  | { kind: 'skipped'; reason: TaskReadIntentSkipReason };

type TaskStatus = Doc<'chatroom_tasks'>['status'];

const TASK_STATUS_OUTCOMES: Record<TaskStatus, ApplyTaskReadIntentOutcome | undefined> = {
  pending: undefined,
  acknowledged: undefined,
  in_progress: { kind: 'already_in_progress' },
  completed: { kind: 'skipped', reason: 'task_terminal' },
  closed: { kind: 'skipped', reason: 'status_not_startable' },
  backlog: { kind: 'skipped', reason: 'status_not_startable' },
  pending_user_review: { kind: 'skipped', reason: 'status_not_startable' },
  backlog_acknowledged: { kind: 'skipped', reason: 'status_not_startable' },
};

function scopeSkipReason(
  task: Doc<'chatroom_tasks'>,
  args: { chatroomId: Id<'chatroom_rooms'>; role: string }
): TaskReadIntentSkipReason | undefined {
  if (task.chatroomId !== args.chatroomId) return 'chatroom_mismatch';
  if (task.assignedTo && task.assignedTo.toLowerCase() !== args.role.toLowerCase()) {
    return 'assigned_elsewhere';
  }
  return undefined;
}

type TaskReadIntentArgs = {
  chatroomId: Id<'chatroom_rooms'>;
  role: string;
  machineId: string;
  taskId: Id<'chatroom_tasks'>;
  expectedStatus: TaskReadFact['expectedStatus'];
  expectedUpdatedAt: number;
};

async function isAuthorizedRole(
  ctx: MutationCtx,
  args: { chatroomId: Id<'chatroom_rooms'>; role: string }
): Promise<boolean> {
  if (args.role.trim().toLowerCase() === 'user') return false;
  return isActiveTeamMemberRole(ctx, args.chatroomId, args.role);
}

async function isLaunchMachineForAssignedTask(
  ctx: MutationCtx,
  args: TaskReadIntentArgs,
  task: Doc<'chatroom_tasks'>
): Promise<boolean> {
  if (!task.assignedTo) return true;
  const launchRequest = await getLastSentLaunchRequestForRole(ctx, {
    chatroomId: args.chatroomId,
    role: args.role,
  });
  return launchRequest !== null && launchRequest.machineId === args.machineId;
}

async function loadScopedTask(
  ctx: MutationCtx,
  args: TaskReadIntentArgs
): Promise<{ task: Doc<'chatroom_tasks'> } | { outcome: ApplyTaskReadIntentOutcome }> {
  const task = await ctx.db.get('chatroom_tasks', args.taskId);
  if (!task) return { outcome: { kind: 'skipped', reason: 'task_not_found' } };
  const skipReason = scopeSkipReason(task, args);
  if (skipReason) return { outcome: { kind: 'skipped', reason: skipReason } };
  if (!(await isLaunchMachineForAssignedTask(ctx, args, task))) {
    return { outcome: { kind: 'skipped', reason: 'not_configured' } };
  }
  return { task };
}

export async function applyTaskReadIntent(
  ctx: MutationCtx,
  args: TaskReadIntentArgs
): Promise<ApplyTaskReadIntentOutcome> {
  if (!(await isAuthorizedRole(ctx, args))) {
    return { kind: 'skipped', reason: 'role_not_in_team' };
  }
  const loaded = await loadScopedTask(ctx, args);
  if ('outcome' in loaded) return loaded.outcome;
  const statusOutcome = TASK_STATUS_OUTCOMES[loaded.task.status];
  if (statusOutcome) return statusOutcome;
  if (!hasExpectedRevision(loaded.task, args.expectedStatus, args.expectedUpdatedAt)) {
    return { kind: 'skipped', reason: 'stale_revision' };
  }
  await transitionTask(ctx, args.taskId, 'in_progress', 'readTask');
  return { kind: 'applied' };
}

function hasExpectedRevision(
  task: Doc<'chatroom_tasks'>,
  expectedStatus: TaskReadFact['expectedStatus'],
  expectedUpdatedAt: number
): boolean {
  return task.status === expectedStatus && task.updatedAt === expectedUpdatedAt;
}
