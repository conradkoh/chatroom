/**
 * Emits one ordered task change per affected machine.
 *
 * The machine comes from the `(chatroomId, role)` placement, so a task that is
 * no longer active, unassigned, or routed to a custom role without a placement
 * produces no entry. A reassignment writes a `delete` to the old machine and an
 * `upsert` to the new machine; a role change on the same machine writes both in
 * stream order. Each entry takes the next shared per-machine action stream
 * position, so task changes order with configuration and command entries.
 * Creating or moving a role placement emits the same entries for the role's
 * already-active tasks, using the slim active task header projection.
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

/** Fields shared by a task row and its active header that form the slim view. */
interface MachineTaskChangeViewSource {
  readonly taskId: Id<'chatroom_tasks'>;
  readonly chatroomId: Id<'chatroom_rooms'>;
  readonly status: MachineTaskChangeStatus;
  readonly assignedTo: string;
  readonly updatedAt: number;
  readonly createdAt: number;
  readonly startInNewSession?: boolean | undefined;
}

/** Single view builder for task rows and active headers on a placement route. */
function toTaskChangeTaskView(
  source: MachineTaskChangeViewSource,
  route: { machineId: string; role: string }
): MachineTaskChangeTaskView {
  return {
    taskId: source.taskId,
    chatroomId: source.chatroomId,
    status: source.status,
    assignedTo: source.assignedTo,
    updatedAt: source.updatedAt,
    createdAt: source.createdAt,
    agentConfig: { role: route.role, machineId: route.machineId },
    ...(source.startInNewSession === undefined
      ? {}
      : { requestsNativeColdSession: source.startInNewSession }),
  };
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
    task: toTaskChangeTaskView(
      {
        taskId: task._id,
        chatroomId: task.chatroomId,
        status: task.status,
        assignedTo: task.assignedTo,
        updatedAt: task.updatedAt,
        createdAt: task.createdAt,
        startInNewSession: task.startInNewSession,
      },
      { machineId: placement.machineId, role: placement.role }
    ),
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

/** Active task header rows assigned to one role, matched case-insensitively. */
async function listActiveTaskHeadersForRole(
  ctx: MutationCtx,
  args: { chatroomId: Id<'chatroom_rooms'>; role: string }
): Promise<Doc<'chatroom_activeTaskHeaders'>[]> {
  const role = normalizePlacementRole(args.role);
  const headers = await ctx.db
    .query('chatroom_activeTaskHeaders')
    .withIndex('by_chatroom', (q) => q.eq('chatroomId', args.chatroomId))
    .collect();
  return headers
    .filter((header) => normalizePlacementRole(header.assignedTo) === role)
    .sort((a, b) => a.createdAt - b.createdAt);
}

async function emitRolePlacementTaskChange(
  ctx: MutationCtx,
  args: {
    readonly header: Doc<'chatroom_activeTaskHeaders'>;
    readonly role: string;
    readonly previousMachineId: string | null;
    readonly machineId: string;
    readonly createdAt: number;
  }
): Promise<void> {
  const { header, role, previousMachineId, machineId, createdAt } = args;
  if (previousMachineId !== null) {
    await insertTaskChange(ctx, {
      machineId: previousMachineId,
      chatroomId: header.chatroomId,
      taskId: header.taskId,
      role,
      op: 'delete',
      task: null,
      origin: 'role_placement',
      createdAt,
    });
  }
  await insertTaskChange(ctx, {
    machineId,
    chatroomId: header.chatroomId,
    taskId: header.taskId,
    role,
    op: 'upsert',
    task: toTaskChangeTaskView(header, { machineId, role }),
    origin: 'role_placement',
    createdAt,
  });
}

/**
 * Emits task changes for the active tasks assigned to a role when its
 * placement is created or moves to another machine. A placement change on the
 * same machine never changes task routing and emits nothing. A move writes a
 * `delete` to the previous machine and an `upsert` to the next for each task.
 */
export async function writeMachineTaskChangesForRolePlacement(
  ctx: MutationCtx,
  args: {
    readonly chatroomId: Id<'chatroom_rooms'>;
    readonly role: string;
    readonly previousMachineId: string | null;
    readonly machineId: string;
    readonly createdAt?: number | undefined;
  }
): Promise<void> {
  if (args.previousMachineId === args.machineId) return;
  const role = normalizePlacementRole(args.role);
  const headers = await listActiveTaskHeadersForRole(ctx, { chatroomId: args.chatroomId, role });
  const createdAt = args.createdAt ?? Date.now();
  for (const header of headers) {
    await emitRolePlacementTaskChange(ctx, {
      header,
      role,
      previousMachineId: args.previousMachineId,
      machineId: args.machineId,
      createdAt,
    });
  }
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
