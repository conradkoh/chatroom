/**
 * Host-copy milestone to step transition map for a backend start request.
 *
 * The host-only executor runs copy-workspace then register-workspace. This pure
 * module is the only place that translates a milestone into a step report, so
 * the step table cannot drift from the host execution order.
 */

import type { EphemeralStartStepId } from '@workspace/backend/src/domain/entities/ephemeral-start.js';

export type HostStartMilestone =
  | 'copy-workspace-running'
  | 'copy-workspace-succeeded'
  | 'register-workspace-running'
  | 'register-workspace-succeeded';

export interface StepTransition {
  step: EphemeralStartStepId;
  state: 'running' | 'succeeded';
}

const TRANSITIONS: Record<HostStartMilestone, StepTransition> = {
  'copy-workspace-running': { step: 'copy-workspace', state: 'running' },
  'copy-workspace-succeeded': { step: 'copy-workspace', state: 'succeeded' },
  'register-workspace-running': { step: 'register-workspace', state: 'running' },
  'register-workspace-succeeded': { step: 'register-workspace', state: 'succeeded' },
};

/** The transition one milestone reports. */
export function transitionsFor(milestone: HostStartMilestone): StepTransition[] {
  return [{ ...TRANSITIONS[milestone] }];
}
