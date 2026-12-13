/**
 * Fleet cause to backend error category and failed step.
 *
 * The host sends only a category and a step. The backend owns the user-facing
 * copy, so host text can never reach the UI. The three time causes (`no-host`,
 * `host-lost`, `setup-timeout`) are written only by the backend sweep and are
 * never produced here.
 */

import type {
  EphemeralStartError,
  EphemeralStartStepId,
} from '@workspace/backend/src/domain/entities/ephemeral-start.js';

import type { FleetCause } from '../protocol.js';

export interface StartCategory {
  errorCategory: EphemeralStartError;
  /** Absent for the two workspace categories, which have no machine step. */
  failedStep?: EphemeralStartStepId;
}

/** The default category for a failure that reports no specific cause. */
const DEFAULT_CATEGORY: Record<EphemeralStartStepId, EphemeralStartError> = {
  'claim-host': 'credential-failed',
  'prepare-image': 'image-unavailable',
  'deliver-credentials': 'credential-failed',
  'create-machine': 'docker-unavailable',
  'open-channel': 'channel-failed',
  'register-daemon': 'registration-failed',
};

/** Causes with one fixed category, whatever step is active. */
const FIXED_CATEGORY: Partial<Record<FleetCause, EphemeralStartError>> = {
  'image-missing': 'image-unavailable',
  'image-pull-failed': 'image-unavailable',
  'docker-unavailable': 'docker-unavailable',
  'docker-socket-denied': 'docker-unavailable',
  'docker-api-error': 'docker-unavailable',
  'handshake-timeout': 'channel-failed',
  'rejected-handshake': 'channel-failed',
  'protocol-error': 'channel-failed',
  'registration-timeout': 'registration-failed',
  'credential-revoked': 'credential-revoked',
};

/** The default category for a failure that reports no specific cause. */
export function defaultFailureFor(step: EphemeralStartStepId): StartCategory {
  return { errorCategory: DEFAULT_CATEGORY[step], failedStep: step };
}

/**
 * A backend or state failure at the credential step is a credential failure.
 * Everywhere else, `state-unreadable` is a machine that did not register.
 */
function backendCategory(step: EphemeralStartStepId, cause: FleetCause): EphemeralStartError {
  if (step === 'deliver-credentials') return 'credential-failed';
  if (cause === 'state-unreadable') return 'registration-failed';
  return DEFAULT_CATEGORY[step];
}

/** Map one fleet cause and the step that was active to the terminal category. */
// fallow-ignore-next-line complexity
export function categoryFor(input: {
  cause: FleetCause;
  activeStep: EphemeralStartStepId;
}): StartCategory {
  // The copy runs before the six steps, so its categories name no step.
  if (input.cause === 'workspace-missing' || input.cause === 'workspace-copy-failed') {
    return { errorCategory: input.cause };
  }
  const failedStep = input.activeStep;
  if (input.cause === 'backend-unavailable' || input.cause === 'state-unreadable') {
    return { errorCategory: backendCategory(failedStep, input.cause), failedStep };
  }
  return {
    errorCategory: FIXED_CATEGORY[input.cause] ?? DEFAULT_CATEGORY[failedStep],
    failedStep,
  };
}
