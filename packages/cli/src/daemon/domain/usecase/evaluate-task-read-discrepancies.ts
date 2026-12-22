import {
  isDeliverableTaskStatus,
  type ActiveTaskStatus,
  type DeliverableTaskStatus,
} from '../entities/assigned-task.js';

/**
 * Task-read discrepancy policy for the daemon task service.
 *
 * The task service records work evidence when an agent turn produces output and
 * tracks the backend status revision it last saw. This module holds the pure
 * decisions: when evidence is stale, when a read intent is due, and which token
 * names one requested backend revision.
 */
const TASK_READ_DISCREPANCY_THRESHOLD_MS = 30_000;
// fallow-ignore-next-line unused-export
export const TASK_WORK_EVIDENCE_FRESHNESS_MS = 60_000;

export interface TaskWorkEvidence {
  readonly chatroomId: string;
  readonly role: string;
  readonly taskId: string;
  readonly firstEvidenceAt: number;
  readonly lastEvidenceAt: number;
}

export type BackendTaskStatusView = {
  readonly status: ActiveTaskStatus;
  readonly updatedAt: number;
};

export type TaskReadDecision =
  | {
      readonly action: 'enqueue';
      readonly expectedStatus: DeliverableTaskStatus;
      readonly expectedUpdatedAt: number;
    }
  | { readonly action: 'drop-evidence' }
  | { readonly action: 'none' };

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

/** Token that names one backend revision the daemon requested a read for. */
function taskReadIntentToken(status: DeliverableTaskStatus, updatedAt: number): string {
  return `${status}:${updatedAt}`;
}

/** True when a tracked read token no longer matches the current backend revision. */
export function shouldPruneTaskReadIntentToken(
  currentToken: string | undefined,
  status: DeliverableTaskStatus,
  updatedAt: number
): boolean {
  return currentToken !== undefined && currentToken !== taskReadIntentToken(status, updatedAt);
}

export type TaskReadIntentPlan =
  | { readonly request: false }
  | {
      readonly request: true;
      readonly token: string;
      readonly expectedStatus: DeliverableTaskStatus;
      readonly expectedUpdatedAt: number;
    };

/** Decides whether one task needs a new read intent for its current backend revision. */
export function planTaskReadIntent(args: {
  backendStatus: BackendTaskStatusView | undefined;
  requestedToken: string | undefined;
}): TaskReadIntentPlan {
  const backendStatus = startableBackendStatus(args.backendStatus);
  if (!backendStatus) return { request: false };
  const token = taskReadIntentToken(backendStatus.status, backendStatus.updatedAt);
  if (args.requestedToken === token) return { request: false };
  return {
    request: true,
    token,
    expectedStatus: backendStatus.status,
    expectedUpdatedAt: backendStatus.updatedAt,
  };
}

function startableBackendStatus(
  backendStatus: BackendTaskStatusView | undefined
): { status: DeliverableTaskStatus; updatedAt: number } | undefined {
  if (!backendStatus) return undefined;
  if (!isDeliverableTaskStatus(backendStatus.status)) return undefined;
  return { status: backendStatus.status, updatedAt: backendStatus.updatedAt };
}

function enqueueDecisionForStartableTask(args: {
  now: number;
  evidence: TaskWorkEvidence;
  backendStatus: BackendTaskStatusView | undefined;
  requestedToken: string | undefined;
  thresholdMs: number;
}): TaskReadDecision {
  if (args.now - args.evidence.firstEvidenceAt < args.thresholdMs) return { action: 'none' };
  const plan = planTaskReadIntent({
    backendStatus: args.backendStatus,
    requestedToken: args.requestedToken,
  });
  if (!plan.request) return { action: 'none' };
  return {
    action: 'enqueue',
    expectedStatus: plan.expectedStatus,
    expectedUpdatedAt: plan.expectedUpdatedAt,
  };
}

// fallow-ignore-next-line unused-export
export function decideTaskReadDiscrepancy(args: {
  now: number;
  evidence: TaskWorkEvidence;
  backendStatus: BackendTaskStatusView | undefined;
  requestedToken: string | undefined;
  thresholdMs?: number | undefined;
  freshnessMs?: number | undefined;
}): TaskReadDecision {
  const thresholdMs = args.thresholdMs ?? TASK_READ_DISCREPANCY_THRESHOLD_MS;
  const freshnessMs = args.freshnessMs ?? TASK_WORK_EVIDENCE_FRESHNESS_MS;
  if (args.now - args.evidence.lastEvidenceAt > freshnessMs) {
    return { action: 'drop-evidence' };
  }
  return enqueueDecisionForStartableTask({
    now: args.now,
    evidence: args.evidence,
    backendStatus: args.backendStatus,
    requestedToken: args.requestedToken,
    thresholdMs,
  });
}

/** One evidence entry with a decision that changes its state. */
export interface TaskReadDiscrepancyEvaluation {
  readonly key: string;
  readonly evidence: TaskWorkEvidence;
  readonly decision: TaskReadDecision;
}

/**
 * Evaluates every tracked work-evidence entry against its backend status view
 * and read token. Entries with no action are omitted.
 */
export function evaluateTaskReadDiscrepancies(args: {
  now: number;
  workEvidence: ReadonlyMap<string, TaskWorkEvidence>;
  backendStatuses: ReadonlyMap<string, BackendTaskStatusView>;
  readIntentTokens: ReadonlyMap<string, string>;
  thresholdMs?: number | undefined;
}): TaskReadDiscrepancyEvaluation[] {
  const evaluations: TaskReadDiscrepancyEvaluation[] = [];
  for (const [key, evidence] of args.workEvidence.entries()) {
    const decision = decideTaskReadDiscrepancy({
      now: args.now,
      evidence,
      backendStatus: args.backendStatuses.get(key),
      requestedToken: args.readIntentTokens.get(key),
      thresholdMs: args.thresholdMs,
    });
    if (decision.action === 'none') continue;
    evaluations.push({ key, evidence, decision });
  }
  return evaluations;
}
