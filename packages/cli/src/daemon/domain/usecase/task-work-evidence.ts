/**
 * Task work-evidence policy for the daemon task service.
 *
 * The task service records work evidence when an agent turn produces output.
 * Delivery and the in-progress re-check ask whether that evidence is still
 * fresh. This module holds those pure decisions.
 */

export const TASK_WORK_EVIDENCE_FRESHNESS_MS = 60_000;

export interface TaskWorkEvidence {
  readonly chatroomId: string;
  readonly role: string;
  readonly taskId: string;
  readonly firstEvidenceAt: number;
  readonly lastEvidenceAt: number;
}

/** Whether work evidence is still fresh at `now`. The freshness boundary counts as fresh. */
export function isTaskWorkEvidenceFresh(
  evidence: TaskWorkEvidence | undefined,
  now: number
): boolean {
  return evidence !== undefined && now - evidence.lastEvidenceAt <= TASK_WORK_EVIDENCE_FRESHNESS_MS;
}

/**
 * Work evidence after one observed turn-progress signal. Stale evidence starts a
 * new episode; fresh evidence extends the current episode.
 */
export function nextTaskWorkEvidence(
  current: TaskWorkEvidence | undefined,
  args: { chatroomId: string; role: string; taskId: string; at: number }
): TaskWorkEvidence {
  if (!current || args.at - current.lastEvidenceAt > TASK_WORK_EVIDENCE_FRESHNESS_MS) {
    return {
      chatroomId: args.chatroomId,
      role: args.role,
      taskId: args.taskId,
      firstEvidenceAt: args.at,
      lastEvidenceAt: args.at,
    };
  }
  return { ...current, lastEvidenceAt: Math.max(current.lastEvidenceAt, args.at) };
}
