/**
 * Role-scoped grouping and change detection for the placement-derived
 * `daemon.taskStatus.listActive` feed.
 *
 * The task service wakes the agent work manager only for roles whose task set
 * or task revision changed. Grouping and comparing the feed is pure, so the
 * change rules stay separate from the delivery state they guard.
 */
import type { AssignedTask } from '../../../../domain/entities/assigned-task.js';

/** One role's slice of the status feed, with the revision that identifies it. */
export interface RoleTaskFeedGroup {
  readonly key: string;
  readonly chatroomId: string;
  readonly role: string;
  readonly tasks: readonly AssignedTask[];
  readonly signature: string;
}

/** One role whose feed entry changed; `tasks` is empty when the role left the feed. */
export interface RoleTaskFeedChange {
  readonly chatroomId: string;
  readonly role: string;
  readonly tasks: readonly AssignedTask[];
}

/** Last observed feed group per `(chatroom, role)` key. */
export type RoleTaskFeedGroups = ReadonlyMap<string, RoleTaskFeedGroup>;

/** Stable key for one `(chatroom, role)` pair; role case is ignored. */
export function roleTaskFeedKey(chatroomId: string, role: string): string {
  return `${chatroomId}:${role.toLowerCase()}`;
}

/**
 * Signature of one role's tasks. A status, revision, assignment or cold-session
 * change alters the signature; a reordered feed does not.
 */
function roleTasksSignature(tasks: readonly AssignedTask[]): string {
  return tasks
    .map((task) =>
      [
        task.taskId,
        task.status,
        task.updatedAt,
        task.assignedTo?.toLowerCase() ?? '',
        task.requestsNativeColdSession === true ? 'cold' : 'warm',
      ].join(':')
    )
    .sort()
    .join('|');
}

/** Groups the feed rows by `(chatroom, role)` and signs each group. */
export function groupRoleTaskFeed(tasks: readonly AssignedTask[]): RoleTaskFeedGroups {
  const buckets = new Map<string, { chatroomId: string; role: string; tasks: AssignedTask[] }>();
  for (const task of tasks) {
    const key = roleTaskFeedKey(task.chatroomId, task.agentConfig.role);
    const bucket = buckets.get(key) ?? {
      chatroomId: task.chatroomId,
      role: task.agentConfig.role,
      tasks: [],
    };
    bucket.tasks.push(task);
    buckets.set(key, bucket);
  }
  const groups = new Map<string, RoleTaskFeedGroup>();
  for (const [key, bucket] of buckets) {
    groups.set(key, { key, ...bucket, signature: roleTasksSignature(bucket.tasks) });
  }
  return groups;
}

/**
 * Lists the roles whose feed entry changed between `previous` and `nextGroups`:
 * a new role, a changed signature, or a role that left the feed. Unchanged
 * roles produce no change, so a duplicate feed emit wakes no role twice.
 */
export function diffRoleTaskFeed(
  previous: RoleTaskFeedGroups,
  nextGroups: RoleTaskFeedGroups
): RoleTaskFeedChange[] {
  return [...changedRoles(previous, nextGroups), ...removedRoles(previous, nextGroups)];
}

function changedRoles(
  previous: RoleTaskFeedGroups,
  nextGroups: RoleTaskFeedGroups
): RoleTaskFeedChange[] {
  const changes: RoleTaskFeedChange[] = [];
  for (const [key, group] of nextGroups) {
    if (previous.get(key)?.signature === group.signature) continue;
    changes.push({ chatroomId: group.chatroomId, role: group.role, tasks: group.tasks });
  }
  return changes;
}

function removedRoles(
  previous: RoleTaskFeedGroups,
  nextGroups: RoleTaskFeedGroups
): RoleTaskFeedChange[] {
  const changes: RoleTaskFeedChange[] = [];
  for (const [key, group] of previous) {
    if (nextGroups.has(key)) continue;
    changes.push({ chatroomId: group.chatroomId, role: group.role, tasks: [] });
  }
  return changes;
}
