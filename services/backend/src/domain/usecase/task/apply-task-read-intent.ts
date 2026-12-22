/**
 * Apply the daemon's durable task read intent.
 *
 * The daemon owns the status of every role it is placed for, so this path
 * retires the transition for a placed role. A custom role without a placement
 * keeps the transition. The intent carries the backend revision the daemon
 * observed: apply it only when the task still has that revision, and resolve
 * business skips instead of throwing so outbox delivery completes without
 * retrying forever.
 */

import { transitionTask } from './transition-task';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import type { TaskReadFact } from '../../../../convex/validators/agent_lifecycle_fact';
import { resolveRolePlacement } from '../agent/get-role-placement';
import { isActiveTeamMemberRole } from '../team/active-team-structure';

export type TaskReadIntentSkipReason =
  | 'role_not_in_team'
  | 'daemon_owned'
  | 'task_not_found'
  | 'chatroom_mismatch'
  | 'assigned_elsewhere'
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

/** True when the daemon owns this role's task status through a machine placement. */
async function isDaemonOwnedRole(
  ctx: MutationCtx,
  args: { chatroomId: Id<'chatroom_rooms'>; role: string }
): Promise<boolean> {
  return (await resolveRolePlacement(ctx, args)) !== null;
}

function loadScopedTask(
  ctx: MutationCtx,
  args: TaskReadIntentArgs
): Promise<Doc<'chatroom_tasks'> | null> {
  return ctx.db.get('chatroom_tasks', args.taskId);
}

export async function applyTaskReadIntent(
  ctx: MutationCtx,
  args: TaskReadIntentArgs
): Promise<ApplyTaskReadIntentOutcome> {
  if (!(await isAuthorizedRole(ctx, args))) {
    return { kind: 'skipped', reason: 'role_not_in_team' };
  }
  if (await isDaemonOwnedRole(ctx, args)) {
    return { kind: 'skipped', reason: 'daemon_owned' };
  }
  const task = await loadScopedTask(ctx, args);
  if (!task) return { kind: 'skipped', reason: 'task_not_found' };
  const skipReason = scopeSkipReason(task, args);
  if (skipReason) return { kind: 'skipped', reason: skipReason };
  const statusOutcome = TASK_STATUS_OUTCOMES[task.status];
  if (statusOutcome) return statusOutcome;
  if (!hasExpectedRevision(task, args.expectedStatus, args.expectedUpdatedAt)) {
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
