/**
 * Deterministic per-role row selection for the compatibility status views.
 *
 * Duplicate projections for one role can come from several workspaces or a
 * stale switch remnant. Readers pick the same "best" row: a live state
 * (working/waiting/starting) beats stopping/offline, and within a class the
 * newest observation wins. This keeps `listStatus` and `getAgentViewStatus`
 * consistent.
 */

type StatusRowLike = {
  status: string;
  lastEventAt?: number | undefined;
  projectedAt?: number | undefined;
};

// fallow-ignore-next-line complexity
function statusRank(status: string): number {
  if (status === 'working' || status === 'waiting' || status === 'starting') return 3;
  if (status === 'stopping') return 2;
  return 1;
}

function observationTime(row: StatusRowLike): number {
  return Math.max(row.lastEventAt ?? 0, row.projectedAt ?? 0);
}

// fallow-ignore-next-line complexity
export function pickBestRoleStatusRow<T extends StatusRowLike>(rows: readonly T[]): T | undefined {
  let best: T | undefined;
  for (const row of rows) {
    if (!best) {
      best = row;
      continue;
    }
    const rankDelta = statusRank(row.status) - statusRank(best.status);
    if (rankDelta > 0) {
      best = row;
    } else if (rankDelta === 0 && observationTime(row) > observationTime(best)) {
      best = row;
    }
  }
  return best;
}
