/**
 * Machine task change contracts for the ordered per-machine action stream.
 *
 * A task change mirrors one routable active task row for one machine. The
 * machine-only view matches the daemon's assigned-task row contract, so the
 * daemon applies it to its durable task store without reading task content.
 */
import { v } from 'convex/values';

import { toLiteralValidators } from './_shared/v-literals-of';

/** Active task statuses carried by a routable task change. */
const MACHINE_TASK_CHANGE_STATUSES = ['pending', 'acknowledged', 'in_progress'] as const;

export type MachineTaskChangeStatus = (typeof MACHINE_TASK_CHANGE_STATUSES)[number];

export const machineTaskChangeStatusValidator = v.union(
  ...toLiteralValidators(MACHINE_TASK_CHANGE_STATUSES)
);

/** True only for an active task status carried by a routable task change. */
export function isMachineTaskChangeStatus(status: string): status is MachineTaskChangeStatus {
  return (MACHINE_TASK_CHANGE_STATUSES as readonly string[]).includes(status);
}

/** Slim active task row for one machine; no task content. */
export const machineTaskChangeTaskViewValidator = v.object({
  taskId: v.id('chatroom_tasks'),
  chatroomId: v.id('chatroom_rooms'),
  status: machineTaskChangeStatusValidator,
  assignedTo: v.string(),
  updatedAt: v.number(),
  createdAt: v.number(),
  agentConfig: v.object({
    role: v.string(),
    machineId: v.string(),
  }),
  requestsNativeColdSession: v.optional(v.boolean()),
});

/** A change either upserts the row or removes (tombstones) it locally. */
const MACHINE_TASK_CHANGE_OPS = ['upsert', 'delete'] as const;

export type MachineTaskChangeOp = (typeof MACHINE_TASK_CHANGE_OPS)[number];

export const machineTaskChangeOpValidator = v.union(
  ...toLiteralValidators(MACHINE_TASK_CHANGE_OPS)
);

/**
 * Which write path emitted the change. The daemon ignores its own projection
 * echoes (`daemon_projection`); legacy status transitions are tagged so later
 * slices can tell them apart from task ingress. A placement create/move emits
 * task changes for already-active tasks, tagged `role_placement`.
 */
export const MACHINE_TASK_CHANGE_ORIGINS = [
  'ingress',
  'legacy_transition',
  'daemon_projection',
  'role_placement',
] as const;

export type MachineTaskChangeOrigin = (typeof MACHINE_TASK_CHANGE_ORIGINS)[number];

export const machineTaskChangeOriginValidator = v.union(
  ...toLiteralValidators(MACHINE_TASK_CHANGE_ORIGINS)
);

/** A task row view, or null on a delete. */
export const machineTaskChangeTaskValidator = v.union(machineTaskChangeTaskViewValidator, v.null());
