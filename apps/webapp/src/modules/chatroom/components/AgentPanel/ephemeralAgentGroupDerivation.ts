// Named `...Derivation` rather than `ephemeralAgentGroup` because the sibling
// `EphemeralAgentGroup.tsx` differs only by case: on case-insensitive
// filesystems (macOS) Vite/TypeScript resolve `./EphemeralAgentGroup` to
// `ephemeralAgentGroup.ts` first, so the component would never load.
import { sortAgentRolesByClass } from '@workspace/shared/domain/agent-role';

import type { AgentStatus } from '../../hooks/useAgentStatuses';

/** The three count buckets shown on the group row. */
export type EphemeralCountKind = 'online' | 'offline' | 'errored';

/**
 * Counts cover every ephemeral role, whether it renders below the group (an
 * active task is assigned) or inside it. `online` and `errored` are disjoint
 * because an errored agent is never online, so `online + offline + errored === total`.
 */
export interface EphemeralGroupCounts {
  online: number;
  offline: number;
  errored: number;
  total: number;
}

export interface EphemeralAgentGroups {
  /** Render-order roles shown below the group row: an active task is assigned to the role. */
  outsideRoles: string[];
  /** Render-order roles inside the group: every other role, including roles with no status row. */
  memberRoles: string[];
  /** null while status data is loading; the group row then shows the loading line. */
  counts: EphemeralGroupCounts | null;
}

export const EPHEMERAL_GROUP_LOADING_LABEL = 'Loading statuses…';
export const EPHEMERAL_GROUP_EMPTY_LABEL = 'No agents in group';

/**
 * Splits ephemeral roles into the rows shown below the disclosure group and the
 * rows shown inside it, and derives the row counts.
 *
 * Constraints:
 * - Order is the class taxonomy order (`sortAgentRolesByClass`), then the role name
 *   alphabetically inside a class. Team order and status array order are irrelevant.
 * - Membership follows `hasAssignedTask` only. A role with an active task assigned
 *   renders outside, whatever its status. Every other role renders inside, including
 *   working or errored roles with no assignment and roles with no status row.
 * - While statuses load no role is outside and counts are `null`, so the row
 *   never flashes a misleading split or zeroed counts.
 * - `online` uses `AgentStatus.online` (the canonical predicate from
 *   `useAgentStatuses`) rather than re-classifying `statusVariant`.
 */
export function deriveEphemeralAgentGroups(
  ephemeralRoles: readonly string[],
  agentStatuses: readonly AgentStatus[],
  isLoadingStatuses: boolean
): EphemeralAgentGroups {
  const orderedRoles = sortAgentRolesByClass(ephemeralRoles);
  if (isLoadingStatuses) {
    return { outsideRoles: [], memberRoles: orderedRoles, counts: null };
  }
  const statusByRole = new Map(agentStatuses.map((status) => [status.role, status]));
  const statusOf = (role: string): AgentStatus | undefined => statusByRole.get(role);
  const isOutside = (role: string): boolean => statusOf(role)?.hasAssignedTask === true;
  const statuses = orderedRoles.map(statusOf);
  const online = statuses.filter((status) => status?.online === true).length;
  const errored = statuses.filter((status) => status?.statusVariant === 'error').length;
  const total = orderedRoles.length;
  return {
    outsideRoles: orderedRoles.filter(isOutside),
    memberRoles: orderedRoles.filter((role) => !isOutside(role)),
    counts: { online, offline: total - online - errored, errored, total },
  };
}

/** Visible title of the disclosure row and the start of its accessible name. */
export function ephemeralGroupTitle(total: number): string {
  return `Ephemeral (${total})`;
}

/**
 * Accessible name for the disclosure toggle. It begins with the visible title so
 * label-in-name holds (voice control users can speak the visible text), then
 * states the counts in words and the action the toggle performs.
 */
export function ephemeralGroupAriaLabel(args: {
  expanded: boolean;
  total: number;
  counts: EphemeralGroupCounts | null;
}): string {
  const title = ephemeralGroupTitle(args.total);
  const action = args.expanded ? 'Hide group.' : 'Show group.';
  if (!args.counts) return `${title}: statuses loading. ${action}`;
  const { online, offline, errored } = args.counts;
  return `${title}: ${online} online, ${offline} offline, ${errored} errored. ${action}`;
}

/**
 * Indicator dot colour for a count. Zero counts are muted so three inactive
 * dots never imply activity; semantic tokens keep light and dark mode correct.
 */
const COUNT_INDICATOR_CLASS: Record<EphemeralCountKind, string> = {
  online: 'bg-chatroom-status-success',
  offline: 'bg-chatroom-text-muted',
  errored: 'bg-chatroom-status-error',
};

export function getCountIndicatorClass(kind: EphemeralCountKind, value: number): string {
  return value === 0 ? 'bg-chatroom-text-muted/40' : COUNT_INDICATOR_CLASS[kind];
}

/** Count text colour: only a non-zero errored count draws attention. */
export function getCountTextClass(kind: EphemeralCountKind, value: number): string {
  return kind === 'errored' && value > 0
    ? 'text-chatroom-status-error'
    : 'text-chatroom-text-muted';
}
