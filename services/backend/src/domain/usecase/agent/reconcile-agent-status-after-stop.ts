import {
  AGENT_OPERATION_BUDGET,
  operationLimitError,
  takeWithinLimit,
} from './agent-operation-limits';
import { projectAgentRoleStatusReadModel } from './project-agent-role-status-read-model';
import type { LifecycleOutboxOrder } from './team-switch-observation';
import type { Doc, Id } from '../../../../convex/_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server';
import { normalizeWorkingDir } from '../../../../convex/workspacePathSecurity';

type RoleStatusRow = Doc<'chatroom_agentRoleStatusReadModel'>;

/** Statuses that claim a live process. A completed stop makes them stale. */
const LIVE_CLAIM_STATUSES: ReadonlySet<RoleStatusRow['status']> = new Set([
  'starting',
  'waiting',
  'working',
  'stopping',
]);

/** One role and optional directory that the daemon reported as stopped. */
export interface StopTarget {
  role: string;
  workingDir?: string | undefined;
}

function isSameWorkingDir(rowDir: string | undefined, scopeDir: string): boolean {
  if (rowDir === undefined) return false;
  try {
    return normalizeWorkingDir(rowDir) === normalizeWorkingDir(scopeDir);
  } catch {
    return false;
  }
}

// fallow-ignore-next-line complexity
function claimsLiveProcess(row: RoleStatusRow): boolean {
  return LIVE_CLAIM_STATUSES.has(row.status) || row.observedPid !== undefined;
}

/**
 * Bounded status rows for the targets a marked team-switch stop reported.
 *
 * Each target reads one role through `by_chatroom_role`, so unrelated roles are
 * never read and their row count cannot block the stop. A row is kept when it
 * belongs to the reporting machine, or when it is a legacy row with no machine
 * id (no machine can claim it, so the reporting machine's completion resets
 * it). When the target names a directory, the row's directory must match. The
 * role `user` is never a stopped agent target.
 */
export async function readStatusRowsForTargets(
  ctx: QueryCtx | MutationCtx,
  args: {
    chatroomId: Id<'chatroom_rooms'>;
    machineId: string;
    targets: readonly StopTarget[];
  }
): Promise<RoleStatusRow[]> {
  const rows = new Map<Id<'chatroom_agentRoleStatusReadModel'>, RoleStatusRow>();
  for (const target of args.targets) {
    const role = target.role.trim().toLowerCase();
    if (role === '') continue;
    if (role === 'user') continue;
    const candidates = await takeWithinLimit(
      ctx.db
        .query('chatroom_agentRoleStatusReadModel')
        .withIndex('by_chatroom_role', (q) => q.eq('chatroomId', args.chatroomId).eq('role', role)),
      AGENT_OPERATION_BUDGET.statusRows,
      'status row'
    );
    for (const row of candidates) {
      if (row.machineId !== undefined && row.machineId !== args.machineId) continue;
      if (target.workingDir !== undefined && !isSameWorkingDir(row.workingDir, target.workingDir))
        continue;
      rows.set(row._id, row);
    }
    if (rows.size > AGENT_OPERATION_BUDGET.statusRows) throw operationLimitError('status row');
  }
  return [...rows.values()];
}

/**
 * Resets role status rows that a completed ordinary `agent.stop` left claiming
 * a live process. Called only after the daemon confirmed every process in scope
 * is stopped (`chatroom_shutdown_complete`). Ordering and machine guards live in
 * `projectAgentRoleStatusReadModel`.
 *
 * The fact names its exact stopped targets, so only those target rows are read
 * and reset. No room scan runs.
 */
// fallow-ignore-next-line complexity
export async function reconcileAgentStatusAfterStop(
  ctx: MutationCtx,
  args: {
    machineId: string;
    chatroomId: Id<'chatroom_rooms'>;
    /** Exact targets the stop reported. */
    targets: readonly StopTarget[];
    emittedAt: number;
    revisionKey: string;
    /** Durable causal position from the daemon outbox, when the fact carries one. */
    outboxOrder?: LifecycleOutboxOrder | undefined;
  }
): Promise<{ reconciledCount: number }> {
  const rows = await readStatusRowsForTargets(ctx, {
    chatroomId: args.chatroomId,
    machineId: args.machineId,
    targets: args.targets,
  });

  let reconciledCount = 0;
  for (const row of rows) {
    if (!claimsLiveProcess(row)) continue;
    const result = await projectAgentRoleStatusReadModel(ctx, {
      chatroomId: row.chatroomId,
      workspaceId: row.workspaceId,
      role: row.role,
      event: { status: 'offline' },
      sourceMachineId: args.machineId,
      sourceEventAt: args.emittedAt,
      sourceRevisionKey: args.revisionKey,
      ...(args.outboxOrder === undefined ? {} : { sourceOutboxOrder: args.outboxOrder }),
      clearObservedPid: true,
      observedAt: args.emittedAt,
    });
    if (result.applied) reconciledCount++;
  }
  return { reconciledCount };
}

/**
 * Terminal reset for a verified marked team-switch stop.
 *
 * The daemon proof makes this fact terminal: every retained active-member row
 * on the reporting machine is written `offline` by document id, clearing the
 * observed PID, active work and stale error, and advancing its causal cursor to
 * the proved outbox position. It does not reselect a launch snapshot, compare
 * revision strings, or run the ordinary ordering guard — a wall-clock rollback
 * must not leave a retained role stuck. Only `finishTeamSwitchStop` may call it.
 *
 * `rows` must be the complete bounded set for the room and machine; an
 * incomplete preflight fails the whole mutation before this runs.
 */
export async function reconcileVerifiedTeamSwitchStopRows(
  ctx: MutationCtx,
  args: {
    scope: { chatroomId: Id<'chatroom_rooms'> };
    rows: readonly RoleStatusRow[];
    emittedAt: number;
    outboxOrder: LifecycleOutboxOrder;
  }
): Promise<{ reconciledRoleCount: number; greatestObservedAt: number }> {
  const now = Date.now();
  let reconciledRoleCount = 0;
  let greatestObservedAt = args.emittedAt;

  for (const row of args.rows) {
    const lastEventAt = Math.max(args.emittedAt, row.lastEventAt ?? 0);
    greatestObservedAt = Math.max(greatestObservedAt, row.lastEventAt ?? 0);
    await ctx.db.patch('chatroom_agentRoleStatusReadModel', row._id, {
      status: 'offline',
      observedPid: undefined,
      observedAt: args.emittedAt,
      activeWork: undefined,
      error: undefined,
      lastEventAt,
      lastLifecycleOrder: args.outboxOrder,
      projectedAt: now,
    });
    reconciledRoleCount++;
  }

  return { reconciledRoleCount, greatestObservedAt };
}
