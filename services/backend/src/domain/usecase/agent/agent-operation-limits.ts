/**
 * Shared budgets for bounded agent operations.
 *
 * The design fixes one room-mutation budget for the switch preflight, bulk
 * start and the favourites plan/apply paths: 128 workspace rows, 512 status
 * rows, 512 snapshots, 256 participants, 128 start/apply workspace x role
 * pairs, 512 inbox commands across every target machine, and 512 owner
 * favourite rows for the Trio to Trio v2 copy. Exceeding one of
 * these is an expected, typed outcome: the operation returns
 * `AGENT_OPERATION_LIMIT` before any write. Unexpected storage or transaction
 * failures are not converted into this error and still roll back normally.
 */

import { ConvexError } from 'convex/values';

import { BACKEND_ERROR_CODES, type BackendError } from '../../../../config/errorCodes';
import { TEAM_PRESETS } from '../../entities/team-presets';

export const AGENT_OPERATION_BUDGET = {
  workspaces: 128,
  statusRows: 512,
  snapshots: 512,
  participants: 256,
  /** Active tasks inspected and rerouted by a switch. */
  activeTasks: 256,
  /** Start/apply workspace x role pairs. */
  pairs: 128,
  /** Inbox rows total across target machines and both statuses. */
  commands: 512,
  /** Owner favourite rows scanned by a Trio to Trio v2 switch copy. */
  favouriteRows: 512,
} as const;

/**
 * Largest built-in team. Built-in role metadata rejects the reserved `user`
 * role at module init, so every preset role is a remotely copied role.
 * Imported or custom structures can persist more roles.
 */
const MAX_BUILTIN_TEAM_ROLES = Math.max(
  ...Object.values(TEAM_PRESETS).map((preset) => preset.roles.length)
);

/** Target chatrooms one apply-to-machine plan or apply may include. */
const APPLY_TO_MACHINE_TARGETS = 32;

/** Budgets for one apply-to-machine plan or apply. */
export const APPLY_TO_MACHINE_BUDGET = {
  /** Active workspace rows read from the source machine while enumerating candidates. */
  workspaceScan: 1000,
  /** Target chatrooms one plan or apply may include. */
  targets: APPLY_TO_MACHINE_TARGETS,
  /** Target × copied-entry pairs: the target cap × the largest built-in team. */
  pairs: APPLY_TO_MACHINE_TARGETS * MAX_BUILTIN_TEAM_ROLES,
  /** Role-status rows read across all targets. */
  statusRows: AGENT_OPERATION_BUDGET.statusRows,
} as const;

/** Typed, expected "too much work for one transaction" outcome. */
export function operationLimitError(what: string): ConvexError<BackendError> {
  return new ConvexError<BackendError>({
    code: BACKEND_ERROR_CODES.AGENT_OPERATION_LIMIT,
    message: `Agent operation exceeded the ${what} limit; nothing was changed.`,
  });
}

/**
 * Reads at most `limit` rows. One extra row is requested so an overflow is
 * detected without reading further; on overflow the caller throws before it
 * performs any write.
 */
export async function takeWithinLimit<T>(
  query: { take(n: number): Promise<T[]> },
  limit: number,
  what: string
): Promise<T[]> {
  const rows = await query.take(limit + 1);
  if (rows.length > limit) throw operationLimitError(what);
  return rows;
}

/** Rejects an operation whose `count` × `perItem` fan-out exceeds `limit`. */
export function assertPairBudget(
  count: number,
  perItem: number,
  what = 'workspace × role pair',
  limit: number = AGENT_OPERATION_BUDGET.pairs
): void {
  if (count * perItem > limit) {
    throw operationLimitError(what);
  }
}
