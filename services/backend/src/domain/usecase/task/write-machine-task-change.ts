/**
 * Emits one ordered task change per affected machine.
 *
 * The machine comes from the `(chatroomId, role)` placement, so a task that is
 * no longer active, unassigned, or routed to a custom role without a placement
 * produces no entry. A reassignment writes a `delete` to the old machine and an
 * `upsert` to the new machine; a role change on the same machine writes both in
 * stream order. Each entry takes the next shared per-machine action stream
 * position, so task changes order with configuration and command entries.
 */
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx } from '../../../../convex/_generated/server';
import {
  isMachineTaskChangeStatus,
  type MachineTaskChangeOp,
  type MachineTaskChangeOrigin,
  type MachineTaskChangeStatus,
} from '../../entities/machine-task-change';
import { normalizePlacementRole, resolveRolePlacement } from '../agent/get-role-placement';
import { bumpMachineActionSeqHead } from '../machine/bump-machine-action-seq-head';

/** Slim active task row the daemon mirrors in its task store. */
export interface MachineTaskChangeTaskView {
  readonly taskId: Id<'chatroom_tasks'>;
  readonly chatroomId: Id<'chatroom_rooms'>;
  readonly status: MachineTaskChangeStatus;
  readonly assignedTo: string;
  readonly updatedAt: number;
  readonly createdAt: number;
  readonly agentConfig: { readonly role: string; readonly machineId: string };
  readonly requestsNativeColdSession?: boolean;
}

/** One routable active task for one machine, or null when not routable. */
interface RoutableTask {
  readonly machineId: string;
  readonly role: string;
  readonly task: MachineTaskChangeTaskView;
}

/**
 * The two rows of one task write. At least one row is present: `previous` is
 * null on creation and `next` is null on deletion.
 */
export type WriteMachineTaskChangeInput =
  | {
      /** Task row before the write. */
      readonly previous: Doc<'chatroom_tasks'>;
      /** Task row after the write, or null on deletion. */
      readonly next: Doc<'chatroom_tasks'> | null;
      readonly origin: MachineTaskChangeOrigin;
    }
  | {
      /** Task row before the write; null on creation. */
      readonly previous: null;
      /** Task row after the write. */
      readonly next: Doc<'chatroom_tasks'>;
      readonly origin: MachineTaskChangeOrigin;
    };

/**
 * Resolves the machine that mirrors one task row: active, assigned, and
 * placed. A row without a placement is routed to a custom agent, never to a
 * daemon stream.
 */
async function resolveRoutableTask(
  ctx: MutationCtx,
  task: Doc<'chatroom_tasks'> | null
): Promise<RoutableTask | null> {
  if (task === null) return null;
  if (!isMachineTaskChangeStatus(task.status)) return null;
  if (task.assignedTo === undefined) return null;
  const placement = await resolveRolePlacement(ctx, {
    chatroomId: task.chatroomId,
    role: task.assignedTo,
  });
  if (!placement) return null;
  return {
    machineId: placement.machineId,
    role: placement.role,
    task: {
      taskId: task._id,
      chatroomId: task.chatroomId,
      status: task.status,
      assignedTo: task.assignedTo,
      updatedAt: task.updatedAt,
      createdAt: task.createdAt,
      agentConfig: { role: placement.role, machineId: placement.machineId },
      ...(task.startInNewSession === undefined
        ? {}
        : { requestsNativeColdSession: task.startInNewSession }),
    },
  };
}

function sameRoute(a: RoutableTask, b: RoutableTask): boolean {
  return (
    a.machineId === b.machineId && normalizePlacementRole(a.role) === normalizePlacementRole(b.role)
  );
}

/** Field-by-field view identity; a no-op write emits no entry. */
function taskViewKey(task: MachineTaskChangeTaskView): string {
  return [
    task.taskId,
    task.chatroomId,
    task.status,
    task.assignedTo,
    task.updatedAt,
    task.createdAt,
    task.agentConfig.role,
    task.agentConfig.machineId,
    task.requestsNativeColdSession === true ? 'cold' : 'warm',
  ].join('\u0000');
}

async function insertTaskChange(
  ctx: MutationCtx,
  args: {
    machineId: string;
    chatroomId: Id<'chatroom_rooms'>;
    taskId: Id<'chatroom_tasks'>;
    role: string;
    op: MachineTaskChangeOp;
    task: MachineTaskChangeTaskView | null;
    origin: MachineTaskChangeOrigin;
    createdAt: number;
  }
): Promise<void> {
  const seq = await bumpMachineActionSeqHead(ctx, args.machineId);
  await ctx.db.insert('chatroom_machineTaskChanges', {
    machineId: args.machineId,
    seq,
    chatroomId: args.chatroomId,
    taskId: args.taskId,
    role: args.role,
    op: args.op,
    task: args.task,
    origin: args.origin,
    createdAt: args.createdAt,
  });
}

/**
 * Writes the stream entries for one task write. Emits nothing when neither the
 * previous nor the next row is routable, or when the routable view is equal.
 */
export async function writeMachineTaskChange(
  ctx: MutationCtx,
  input: WriteMachineTaskChangeInput
): Promise<void> {
  const previous = await resolveRoutableTask(ctx, input.previous);
  const next = await resolveRoutableTask(ctx, input.next);
  if (previous === null && next === null) return;

  const anchor = input.previous ?? input.next;
  const chatroomId = anchor.chatroomId;
  const taskId = anchor._id;
  const createdAt = Date.now();

  if (previous !== null && next !== null && sameRoute(previous, next)) {
    if (taskViewKey(previous.task) === taskViewKey(next.task)) return;
    await insertTaskChange(ctx, {
      machineId: next.machineId,
      chatroomId,
      taskId,
      role: next.role,
      op: 'upsert',
      task: next.task,
      origin: input.origin,
      createdAt,
    });
    return;
  }

  if (previous !== null) {
    await insertTaskChange(ctx, {
      machineId: previous.machineId,
      chatroomId,
      taskId,
      role: previous.role,
      op: 'delete',
      task: null,
      origin: input.origin,
      createdAt,
    });
  }
  if (next !== null) {
    await insertTaskChange(ctx, {
      machineId: next.machineId,
      chatroomId,
      taskId,
      role: next.role,
      op: 'upsert',
      task: next.task,
      origin: input.origin,
      createdAt,
    });
  }
}
