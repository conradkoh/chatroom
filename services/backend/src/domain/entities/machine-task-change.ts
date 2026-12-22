/**
 * Machine task change contracts for the ordered per-machine action stream.
 *
 * A task change mirrors one routable active task row for one machine. The
 * machine-only view matches the daemon's assigned-task row contract, so the
 * daemon applies it to its durable task store without reading task content.
 */
import { v } from 'convex/values';

/** Active task statuses carried by a routable task change. */
export const machineTaskChangeStatusValidator = v.union(
  v.literal('pending'),
  v.literal('acknowledged'),
  v.literal('in_progress')
);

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
export const machineTaskChangeOpValidator = v.union(v.literal('upsert'), v.literal('delete'));

/**
 * Which write path emitted the change. The daemon ignores its own projection
 * echoes (`daemon_projection`); legacy status transitions are tagged so later
 * slices can tell them apart from task ingress.
 */
export const machineTaskChangeOriginValidator = v.union(
  v.literal('ingress'),
  v.literal('legacy_transition'),
  v.literal('daemon_projection')
);

/** A task row view, or null on a delete. */
export const machineTaskChangeTaskValidator = v.union(machineTaskChangeTaskViewValidator, v.null());
