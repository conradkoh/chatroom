import type { RefreshModelsOutcome } from './models-refresh.js';
import type { RefreshMachineCapabilitiesOutcome } from '../domain/usecase/refresh-machine-capabilities.js';

// fallow-ignore-next-line unused-export
export const CAPABILITIES_REFRESH_STATUSES = ['completed', 'skipped_no_changes', 'failed'] as const;
export type CapabilitiesRefreshStatus = (typeof CAPABILITIES_REFRESH_STATUSES)[number];

export function capabilitiesOutcomeToStatus(
  outcome: RefreshModelsOutcome | RefreshMachineCapabilitiesOutcome
): {
  status: CapabilitiesRefreshStatus;
  errorMessage?: string | undefined;
  /** Post-write-policy per-harness counts; only a `pushed` refresh has them. */
  modelCounts?: Record<string, number> | undefined;
} {
  switch (outcome.kind) {
    case 'pushed':
      return { status: 'completed', modelCounts: outcome.modelCounts };
    case 'skipped_no_changes':
      return { status: 'skipped_no_changes' };
    case 'failed':
      return { status: 'failed', errorMessage: outcome.message };
    case 'noop':
      return { status: 'failed', errorMessage: 'Daemon configuration unavailable' };
    default: {
      const _exhaustive: never = outcome;
      return _exhaustive;
    }
  }
}
