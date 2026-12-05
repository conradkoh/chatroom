import type { Doc } from '@workspace/backend/convex/_generated/dataModel';
import {
  normalizeTaskEnvelope,
  type TaskSessionPolicy,
} from '@workspace/shared/domain/task-envelope';

/** The session-policy control on a scheduled prompt. */
export interface ScheduledPromptPolicy {
  sessionPolicy: TaskSessionPolicy;
}

/**
 * Policy for a fresh form that was not opened from the composer. Matches the
 * server's create default (services/backend/convex/scheduledPrompts.ts `create`).
 */
export const DEFAULT_SCHEDULED_PROMPT_POLICY: ScheduledPromptPolicy = {
  sessionPolicy: 'new',
};

/**
 * Effective session policy of a stored row. Rows without an envelope start a new
 * session when they fire, as `effectiveEnvelope` does in scheduledPrompts.ts.
 */
export function scheduledPromptPolicy(
  row: Pick<Doc<'chatroom_scheduledPrompts'>, 'taskEnvelope'>
): ScheduledPromptPolicy {
  const envelope = normalizeTaskEnvelope({
    taskEnvelope: row.taskEnvelope,
    startInNewSession: true,
  });
  return { sessionPolicy: envelope.sessionPolicy };
}

/** Read-only session summary shown on scheduled prompt cards. */
export function formatScheduledPromptPolicy(policy: ScheduledPromptPolicy): string {
  return policy.sessionPolicy === 'new' ? 'New session' : 'Existing session';
}

/**
 * Only the fields that differ between `from` and `to`. An edit sends just what the
 * user changed, so it never overwrites a concurrent sidebar toggle it did not touch.
 */
export function changedPolicyFields(
  from: ScheduledPromptPolicy,
  to: ScheduledPromptPolicy
): Partial<ScheduledPromptPolicy> {
  return {
    ...(to.sessionPolicy !== from.sessionPolicy ? { sessionPolicy: to.sessionPolicy } : {}),
  };
}
