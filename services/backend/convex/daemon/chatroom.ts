/**
 * Server-centric snapshot of every model that decides whether a chatroom task
 * reaches its agent.
 *
 * `chatroom debug` merges this with the daemon's local state so a reader can
 * tell which side of the boundary a value came from. Every entry under `models`
 * is keyed by table name, so the dump states which model was queried.
 *
 * The statuses here are independent and are deliberately not collapsed:
 *
 * - `chatroom_tasks.status` — `pending → acknowledged → in_progress → completed`,
 *   advanced by the **agent** via `claimTask` / `startTask` / `completeTask`.
 * - `chatroomWorkspaceTaskInbox.status` — `pending → processed`, advanced by the
 *   **daemon** when it takes a notification off its own queue.
 *
 * A processed notification next to a pending task is therefore the "notified but
 * silently dropped" signature, not a contradiction. `chatroom_taskDeliveryReceipts`
 * is what distinguishes "never delivered" from "delivered but never started"
 * (`deliveredAt` set, `startedAt` unset).
 */

import { v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import {
  getRolePlacementOrLegacy,
  listRolePlacementsForChatroom,
  type RolePlacementView,
} from '../../src/domain/usecase/agent/get-role-placement';
import type { Doc, Id } from '../_generated/dataModel';
import { query, type QueryCtx } from '../_generated/server';
import { requireChatroomAccess } from '../auth/chatroomAccess';
import { requireMachineOwner } from '../auth/cli/machineAccess';

const DEFAULT_ROW_LIMIT = 10;
const MAX_ROW_LIMIT = 50;
const CONTENT_PREVIEW_CHARS = 160;

/** Always returned in full — a stuck task must never be truncated out of the dump. */
const ACTIVE_TASK_STATUSES = ['pending', 'acknowledged', 'in_progress'] as const;

/** Bounded per-model snapshot counts, kept small so the dump stays readable. */
type ModelSnapshot<T> = {
  /** Total rows that exist for this model in scope, before `rows` was truncated. */
  count: number;
  rows: T[];
};

function bounded<T>(count: number, rows: T[], limit: number): ModelSnapshot<T> {
  return { count, rows: rows.slice(0, limit) };
}

/** Task content can be large; keep a preview and be explicit that it was trimmed. */
function toTaskRow(task: Doc<'chatroom_tasks'>) {
  const { content, ...rest } = task;
  return {
    ...rest,
    contentPreview:
      content.length > CONTENT_PREVIEW_CHARS
        ? `${content.slice(0, CONTENT_PREVIEW_CHARS)}…`
        : content,
    contentLength: content.length,
  };
}

interface PlacementInboxTarget {
  machineId: string;
  role: string;
  source: 'placement';
  updatedAt: number;
}

interface LegacyInboxTarget {
  machineId: string;
  role: string;
  source: 'legacy';
  teamStructureId: string;
  requestedAt: number;
}

type TaskInboxTarget = PlacementInboxTarget | LegacyInboxTarget;

interface RoutedTaskPlacement {
  taskId: Id<'chatroom_tasks'>;
  assignedTo: string | undefined;
  source: RolePlacementView['source'];
  machineId: string;
  role: string;
}

interface UnroutedTaskPlacement {
  taskId: Id<'chatroom_tasks'>;
  assignedTo: string | undefined;
  source: null;
  machineId: null;
  role: null;
}

type ActiveTaskPlacement = RoutedTaskPlacement | UnroutedTaskPlacement;

function isActiveRemoteRequest(
  activeStructureIds: ReadonlySet<string>,
  request: Doc<'chatroom_agentLastSentLaunchRequests'>
): boolean {
  return request.agentType === 'remote' && activeStructureIds.has(request.teamStructureId);
}

function legacyInboxTarget(
  activeStructureIds: ReadonlySet<string>,
  placedRoles: ReadonlySet<string>,
  request: Doc<'chatroom_agentLastSentLaunchRequests'>
): LegacyInboxTarget | undefined {
  if (!isActiveRemoteRequest(activeStructureIds, request)) return undefined;
  const role = request.role.trim().toLowerCase();
  if (placedRoles.has(role)) return undefined;
  return {
    machineId: request.machineId,
    role,
    source: 'legacy',
    teamStructureId: request.teamStructureId,
    requestedAt: request.requestedAt,
  };
}

function keepNewestLegacyTarget(
  targets: Map<string, LegacyInboxTarget>,
  target: LegacyInboxTarget
): void {
  const key = `${target.machineId}:${target.role}`;
  const current = targets.get(key);
  if (current && current.requestedAt >= target.requestedAt) return;
  targets.set(key, target);
}

/**
 * One inbox fan-out target per (machineId, role). Placements win; legacy
 * remote launch requests for the active team structure fill unconverted roles.
 */
function resolveTaskInboxTargets(
  activeTeamStructures: readonly Doc<'chatroom_activeTeamStructures'>[],
  launchRequests: readonly Doc<'chatroom_agentLastSentLaunchRequests'>[],
  placements: readonly Doc<'chatroom_agentRolePlacements'>[]
): TaskInboxTarget[] {
  const activeStructureIds = new Set(activeTeamStructures.map((row) => row.teamStructureId));
  const placedRoles = new Set(placements.map((placement) => placement.role));
  const targets = new Map<string, TaskInboxTarget>();

  for (const placement of placements) {
    targets.set(`${placement.machineId}:${placement.role}`, {
      machineId: placement.machineId,
      role: placement.role,
      source: 'placement',
      updatedAt: placement.updatedAt,
    });
  }
  const legacyTargets = new Map<string, LegacyInboxTarget>();
  for (const request of launchRequests) {
    const target = legacyInboxTarget(activeStructureIds, placedRoles, request);
    if (target) keepNewestLegacyTarget(legacyTargets, target);
  }
  for (const [key, target] of legacyTargets) {
    if (!targets.has(key)) targets.set(key, target);
  }

  return [...targets.values()].sort((a, b) => a.role.localeCompare(b.role));
}

function taskPlacementFromView(
  task: Doc<'chatroom_tasks'>,
  placement: RolePlacementView | null
): ActiveTaskPlacement {
  if (!placement) {
    return {
      taskId: task._id,
      assignedTo: task.assignedTo,
      source: null,
      machineId: null,
      role: null,
    };
  }
  return {
    taskId: task._id,
    assignedTo: task.assignedTo,
    source: placement.source,
    machineId: placement.machineId,
    role: placement.role,
  };
}

async function resolveTaskPlacement(
  ctx: QueryCtx,
  task: Doc<'chatroom_tasks'>
): Promise<ActiveTaskPlacement> {
  if (!task.assignedTo) return taskPlacementFromView(task, null);
  const placement = await getRolePlacementOrLegacy(ctx, {
    chatroomId: task.chatroomId,
    role: task.assignedTo,
  });
  return taskPlacementFromView(task, placement);
}

/** Resolves the routing source for each active task's role. */
async function resolveActiveTaskPlacements(
  ctx: QueryCtx,
  activeTasks: readonly Doc<'chatroom_tasks'>[]
): Promise<ActiveTaskPlacement[]> {
  return Promise.all(activeTasks.map((task) => resolveTaskPlacement(ctx, task)));
}

export const debug = query({
  args: {
    ...SessionIdArg,
    machineId: v.string(),
    chatroomId: v.id('chatroom_rooms'),
    limit: v.optional(v.number()),
  },
  // fallow-ignore-next-line complexity
  handler: async (ctx, args) => {
    await requireMachineOwner(ctx, args.sessionId, args.machineId);
    await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    const limit = Math.min(args.limit ?? DEFAULT_ROW_LIMIT, MAX_ROW_LIMIT);

    const [
      activeTasksByStatus,
      recentCompletedTasks,
      launchRequests,
      activeTeamStructures,
      placements,
    ] = await Promise.all([
      Promise.all(
        ACTIVE_TASK_STATUSES.map((status) =>
          ctx.db
            .query('chatroom_tasks')
            .withIndex('by_chatroom_status', (q) =>
              q.eq('chatroomId', args.chatroomId).eq('status', status)
            )
            .collect()
        )
      ),
      ctx.db
        .query('chatroom_tasks')
        .withIndex('by_chatroom_status', (q) =>
          q.eq('chatroomId', args.chatroomId).eq('status', 'completed')
        )
        .order('desc')
        .take(limit),
      ctx.db
        .query('chatroom_agentLastSentLaunchRequests')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', args.chatroomId))
        .collect(),
      ctx.db
        .query('chatroom_activeTeamStructures')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', args.chatroomId))
        .collect(),
      listRolePlacementsForChatroom(ctx, { chatroomId: args.chatroomId }),
    ]);

    const activeTasks = activeTasksByStatus
      .flat()
      .sort((a, b) => a.queuePosition - b.queuePosition);

    // Notification events and delivery receipts are looked up per task rather
    // than per chatroom, so the snapshot stays bounded by the tasks above and
    // every row here correlates with a task row above.
    const taskIds = [...activeTasks, ...recentCompletedTasks].map((task) => task._id);
    const [inboxEventsByTask, receiptsByTask] = await Promise.all([
      Promise.all(
        taskIds.map((taskId) =>
          ctx.db
            .query('chatroomWorkspaceTaskInbox')
            .withIndex('by_chatroom_taskId', (q) =>
              q.eq('chatroomId', args.chatroomId).eq('taskId', taskId)
            )
            .collect()
        )
      ),
      Promise.all(
        taskIds.map((taskId) =>
          ctx.db
            .query('chatroom_taskDeliveryReceipts')
            .withIndex('by_taskId', (q) => q.eq('taskId', taskId))
            .collect()
        )
      ),
    ]);

    // Inbox events are reported for every machine, not just the calling one:
    // "no event for my machine" is itself the answer when a task was routed
    // elsewhere, and each row carries its own machineId.
    const inboxEvents = inboxEventsByTask.flat().sort((a, b) => b.createdAt - a.createdAt);
    const receipts = receiptsByTask.flat().sort((a, b) => b.deliveredAt - a.deliveredAt);

    const [pendingCommands, processingCommands] = await Promise.all([
      ctx.db
        .query('chatroom_machineCommandInbox')
        .withIndex('by_machine_status_deadline', (q) =>
          q.eq('machineId', args.machineId).eq('status', 'pending')
        )
        .collect(),
      ctx.db
        .query('chatroom_machineCommandInbox')
        .withIndex('by_machine_status_deadline', (q) =>
          q.eq('machineId', args.machineId).eq('status', 'processing')
        )
        .collect(),
    ]);
    const machineCommands = [...pendingCommands, ...processingCommands]
      .filter((row) => 'chatroomId' in row.command && row.command.chatroomId === args.chatroomId)
      .sort((a, b) => a.createdAt - b.createdAt);

    // Fan-out targets the task-inbox writer resolves for this chatroom: one
    // target per (machineId, role) from placements, with legacy launch
    // requests filling unconverted roles. Zero targets is the stuck-pending
    // precondition.
    const resolvedTargets = resolveTaskInboxTargets(
      activeTeamStructures,
      launchRequests,
      placements
    );
    const activeTaskPlacements = await resolveActiveTaskPlacements(ctx, activeTasks);

    const taskRows = [...activeTasks, ...recentCompletedTasks].map(toTaskRow);

    return {
      queriedAt: Date.now(),
      machineId: args.machineId,
      chatroomId: args.chatroomId,
      resolvedTargets: {
        count: resolvedTargets.length,
        rows: resolvedTargets.slice(0, limit),
      },
      activeTaskPlacements,
      models: {
        chatroom_tasks: {
          count: taskRows.length,
          /** Active tasks are never limited; `rows` continues with recent completions. */
          activeCount: activeTasks.length,
          rows: taskRows,
        },
        chatroomWorkspaceTaskInbox: bounded(inboxEvents.length, inboxEvents, limit),
        chatroom_taskDeliveryReceipts: bounded(receipts.length, receipts, limit),
        chatroom_agentLastSentLaunchRequests: bounded(
          launchRequests.length,
          [...launchRequests].sort((a, b) => b.requestedAt - a.requestedAt),
          limit
        ),
        chatroom_agentRolePlacements: bounded(placements.length, placements, limit),
        chatroom_activeTeamStructures: bounded(
          activeTeamStructures.length,
          activeTeamStructures,
          limit
        ),
        chatroom_machineCommandInbox: bounded(machineCommands.length, machineCommands, limit),
      },
    };
  },
});
