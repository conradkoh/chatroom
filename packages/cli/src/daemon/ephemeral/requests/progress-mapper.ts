/**
 * Milestone to step transition map for a backend start request.
 *
 * The create core emits milestones in one fixed order. This pure module is the
 * only place that translates a milestone into a step report, so the step table
 * cannot drift from the create sequence.
 *
 * Step 3 ("deliver credentials") covers the container create, because the
 * machine id is the Docker id and must exist before the mint. Step 4 covers
 * the container start. No two steps are ever running at once.
 */

import type { EphemeralStartStepId } from '@workspace/backend/src/domain/entities/ephemeral-start.js';

import type { CreateMilestone } from '../application/create-machine.js';

export interface StepTransition {
  step: EphemeralStartStepId;
  state: 'running' | 'succeeded';
  machineId?: string;
}

/** The fixed transitions, one list per milestone except `container-created`. */
const FIXED_TRANSITIONS: Record<
  Exclude<CreateMilestone, 'container-created'>,
  readonly StepTransition[]
> = {
  'credentials-preparing': [],
  // The copy runs before the six machine steps; the executor writes the setup
  // row directly, so this milestone has no step transition.
  'workspace-copied': [],
  'image-ready': [
    { step: 'prepare-image', state: 'succeeded' },
    { step: 'deliver-credentials', state: 'running' },
  ],
  'credentials-delivered': [
    { step: 'deliver-credentials', state: 'succeeded' },
    { step: 'create-machine', state: 'running' },
  ],
  'container-started': [
    { step: 'create-machine', state: 'succeeded' },
    { step: 'open-channel', state: 'running' },
  ],
  'channel-open': [
    { step: 'open-channel', state: 'succeeded' },
    { step: 'register-daemon', state: 'running' },
  ],
  registered: [{ step: 'register-daemon', state: 'succeeded' }],
};

/** The transitions one milestone reports, in order. */
export function transitionsFor(milestone: CreateMilestone, machineId?: string): StepTransition[] {
  if (milestone === 'container-created') {
    return [
      {
        step: 'deliver-credentials',
        state: 'running',
        ...(machineId === undefined ? {} : { machineId }),
      },
    ];
  }
  return [...FIXED_TRANSITIONS[milestone]];
}
