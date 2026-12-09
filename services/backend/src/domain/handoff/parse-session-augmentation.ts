import {
  normalizeTaskEnvelope,
  requestsNewSession,
  type TaskEnvelopeV1,
} from '@workspace/shared/domain/task-envelope';

import { roleSupportsSessionAugmentation } from '../entities/team-agent-settings';

export type SessionAugmentationMode = 'none' | 'new_session';
export interface TaskSessionAugmentationInput {
  content: string;
  taskEnvelope?: TaskEnvelopeV1 | undefined;
  startInNewSession: boolean | undefined;
}
// Deliberate sequential precedence: explicit envelope, then legacy scalar, then
// role default. Each branch is a short, independently testable decision.
// fallow-ignore-next-line complexity
export function resolveSessionAugmentationForTask(
  task: TaskSessionAugmentationInput,
  role: string
): SessionAugmentationMode {
  // An explicit envelope is the immutable request policy and wins over every
  // legacy scalar. A malformed explicit envelope is never silently coerced.
  if (task.taskEnvelope !== undefined) {
    const envelope = normalizeTaskEnvelope({ taskEnvelope: task.taskEnvelope });
    return envelope.sessionPolicy === 'new' ? 'new_session' : 'none';
  }
  if (task.startInNewSession !== undefined) {
    return task.startInNewSession ? 'new_session' : 'none';
  }
  return resolveSessionAugmentationForRole(role);
}

/**
 * Direct native cold-restart intent. Delegates to the shared policy reader so
 * this decision and the history read surfaces cannot diverge.
 */
export function taskRequestsNativeColdSession(task: TaskSessionAugmentationInput): boolean {
  return requestsNewSession(task);
}

export function shouldEmitSessionAugmentation(
  role: string,
  mode: SessionAugmentationMode
): boolean {
  return roleSupportsSessionAugmentation(role) || mode === 'new_session';
}

function resolveSessionAugmentationForRole(role: string): SessionAugmentationMode {
  if (!roleSupportsSessionAugmentation(role)) return 'none';
  return 'new_session';
}

export function sessionAugmentationToWantResume(mode: SessionAugmentationMode): boolean {
  return mode === 'none';
}

export function sessionAugmentationNewSessionStarted(mode: SessionAugmentationMode): boolean {
  return mode === 'new_session';
}
