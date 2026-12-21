import { NATIVE_DELIVERY_RECONCILE_MS } from '@workspace/backend/config/reliability.js';

export const TASK_READ_DISCREPANCY_THRESHOLD_MS = 30_000;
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

export type BackendTaskStatusView = {
  readonly status: 'pending' | 'acknowledged' | 'in_progress';
  readonly updatedAt: number;
};

export type TaskReadDecision =
  | {
      readonly action: 'enqueue';
      readonly expectedStatus: 'pending' | 'acknowledged';
      readonly expectedUpdatedAt: number;
    }
  | { readonly action: 'drop-evidence' }
  | { readonly action: 'none' };

function startableBackendStatus(
  backendStatus: BackendTaskStatusView | undefined
): { status: 'pending' | 'acknowledged'; updatedAt: number } | undefined {
  if (!backendStatus) return undefined;
  if (backendStatus.status === 'in_progress') return undefined;
  return { status: backendStatus.status, updatedAt: backendStatus.updatedAt };
}

function decisionThresholds(args: { thresholdMs?: number; freshnessMs?: number }): {
  thresholdMs: number;
  freshnessMs: number;
} {
  return {
    thresholdMs: args.thresholdMs ?? TASK_READ_DISCREPANCY_THRESHOLD_MS,
    freshnessMs: args.freshnessMs ?? TASK_WORK_EVIDENCE_FRESHNESS_MS,
  };
}

function enqueueDecisionForStartableTask(args: {
  now: number;
  evidence: TaskWorkEvidence;
  backendStatus: BackendTaskStatusView | undefined;
  requestedToken: string | undefined;
  thresholdMs: number;
}): TaskReadDecision {
  const backendStatus = startableBackendStatus(args.backendStatus);
  if (!backendStatus) return { action: 'none' };
  if (args.now - args.evidence.firstEvidenceAt < args.thresholdMs) return { action: 'none' };
  const token = `${backendStatus.status}:${backendStatus.updatedAt}`;
  if (args.requestedToken === token) return { action: 'none' };
  return {
    action: 'enqueue',
    expectedStatus: backendStatus.status,
    expectedUpdatedAt: backendStatus.updatedAt,
  };
}

export function decideTaskReadDiscrepancy(args: {
  now: number;
  evidence: TaskWorkEvidence;
  backendStatus: BackendTaskStatusView | undefined;
  requestedToken: string | undefined;
  thresholdMs?: number;
  freshnessMs?: number;
}): TaskReadDecision {
  const { thresholdMs, freshnessMs } = decisionThresholds(args);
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

export interface TaskReadDiscrepancyWatcher {
  start(): void;
  stop(): void;
  /** Clears role-scoped evidence held for discrepancy evaluation. */
  clearRole(chatroomId: string, role: string): void;
}

export function createTaskReadDiscrepancyWatcher(deps: {
  evaluate: () => void | Promise<void>;
  isStopped: () => boolean;
  intervalMs?: number;
  /** Clears the role-scoped evidence the evaluator reads (work evidence and read tokens). */
  clearRoleEvidence?: ((chatroomId: string, role: string) => void) | undefined;
}): TaskReadDiscrepancyWatcher {
  const intervalMs = deps.intervalMs ?? NATIVE_DELIVERY_RECONCILE_MS;
  let timer: ReturnType<typeof setInterval> | undefined;

  const stop = (): void => {
    if (timer) clearInterval(timer);
    timer = undefined;
  };

  return {
    start: () => {
      if (timer) return;
      timer = setInterval(() => {
        if (deps.isStopped()) return;
        try {
          void Promise.resolve(deps.evaluate()).catch((error: unknown) => {
            console.warn('[TaskService] task-read discrepancy evaluation failed:', error);
          });
        } catch (error) {
          console.warn('[TaskService] task-read discrepancy evaluation failed:', error);
        }
      }, intervalMs);
      timer.unref?.();
    },
    stop,
    clearRole: (chatroomId, role) => {
      deps.clearRoleEvidence?.(chatroomId, role);
    },
  };
}
