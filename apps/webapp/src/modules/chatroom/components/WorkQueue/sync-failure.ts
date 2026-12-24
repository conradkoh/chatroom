export type TaskSyncFailureState = 'retrying' | 'failed';

export type TaskSyncFailureReason =
  'send_error' | 'backend_rejected' | 'superseded' | 'invalid_fact';

export interface TaskSyncFailure {
  state: TaskSyncFailureState;
  reason: TaskSyncFailureReason;
  error: string;
  attempts: number;
  firstFailureAt: number;
  lastAttemptAt: number;
}

const REASON_LABELS: Record<TaskSyncFailureReason, string> = {
  send_error: 'Send error',
  backend_rejected: 'Server rejected the update',
  superseded: 'Server status differs',
  invalid_fact: 'Invalid update',
};

export interface SyncFailureCopy {
  /** Marker text and modal state label. */
  text: string;
  /** Marker tooltip. */
  title: string;
  /** Plain-language reason for the modal. */
  reasonLabel: string;
}

export function describeSyncFailure(failure: TaskSyncFailure): SyncFailureCopy {
  const reasonLabel = REASON_LABELS[failure.reason] ?? String(failure.reason).replaceAll('_', ' ');
  if (failure.state === 'retrying') {
    return {
      text: 'Task status sync retrying',
      title: `Task status sync retrying — attempt ${failure.attempts}. The daemon retries automatically. ${failure.error}`,
      reasonLabel,
    };
  }
  return {
    text: 'Task status sync failed',
    title: `Task status sync failed — ${reasonLabel}. ${failure.error}`,
    reasonLabel,
  };
}
