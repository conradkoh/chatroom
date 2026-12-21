/**
 * `daemon.refreshCapabilities` command — refresh machine capabilities, then report the
 * outcome for a batch when the command carries one.
 */

import type { RefreshMachineCapabilitiesOutcome } from './refresh-machine-capabilities.js';
import { getErrorMessage } from '../../../utils/convex-error.js';

// fallow-ignore-next-line unused-export
export const CAPABILITIES_REFRESH_STATUSES = ['completed', 'skipped_no_changes', 'failed'] as const;
export type CapabilitiesRefreshStatus = (typeof CAPABILITIES_REFRESH_STATUSES)[number];

export interface CapabilitiesRefreshReport {
  status: CapabilitiesRefreshStatus;
  errorMessage?: string | undefined;
  /** Post-write-policy per-harness counts; only a `pushed` refresh has them. */
  modelCounts?: Record<string, number> | undefined;
}

export interface CapabilitiesRefreshPort {
  refresh(): Promise<RefreshMachineCapabilitiesOutcome>;
}

export interface CapabilitiesRefreshReportPort {
  /** Reports one refresh outcome; the adapter adds session and machine identity. */
  reportCapabilitiesRefreshResult(args: {
    batchId: string;
    status: CapabilitiesRefreshStatus;
    errorMessage?: string | undefined;
    modelCounts?: Record<string, number> | undefined;
  }): Promise<unknown>;
}

export interface RefreshCapabilitiesDeps {
  capabilities: CapabilitiesRefreshPort;
  report: CapabilitiesRefreshReportPort;
  log?: ((message: string) => void) | undefined;
  warn?: ((message: string) => void) | undefined;
}

export interface RefreshCapabilitiesEvent {
  batchId?: string | undefined;
}

// fallow-ignore-next-line unused-export
export function capabilitiesOutcomeToReport(
  outcome: RefreshMachineCapabilitiesOutcome
): CapabilitiesRefreshReport {
  if (outcome.kind === 'pushed') return { status: 'completed', modelCounts: outcome.modelCounts };
  if (outcome.kind === 'skipped_no_changes') return { status: 'skipped_no_changes' };
  if (outcome.kind === 'failed') return { status: 'failed', errorMessage: outcome.message };
  return { status: 'failed', errorMessage: 'Daemon configuration unavailable' };
}

/**
 * True when Convex rejected the call because the backend's
 * `reportCapabilitiesRefreshResult` validator has no `modelCounts` field
 * (a backend older than this CLI).
 */
function isUnknownModelCountsArgError(error: unknown): boolean {
  const message = getErrorMessage(error);
  return (
    message.includes('modelCounts') &&
    /extra field|not in the validator|ArgumentValidationError/.test(message)
  );
}

/**
 * Reports one refresh outcome, re-issuing the call without `modelCounts` when an
 * older backend's validator rejects the field — the same fallback
 * `retryHandoffWithoutSnapshot` uses for `senderAgent`. Convex validates
 * arguments before the handler runs, so the rejected first call wrote nothing
 * and the retry cannot duplicate a result.
 */
async function reportRefreshResult(
  report: CapabilitiesRefreshReportPort,
  batchId: string,
  result: CapabilitiesRefreshReport
): Promise<void> {
  const args = {
    batchId,
    status: result.status,
    errorMessage: result.errorMessage,
    modelCounts: result.modelCounts,
  };
  try {
    await report.reportCapabilitiesRefreshResult(args);
  } catch (error) {
    if (result.modelCounts === undefined || !isUnknownModelCountsArgError(error)) throw error;
    const { modelCounts: _rejected, ...withoutCounts } = args;
    await report.reportCapabilitiesRefreshResult(withoutCounts);
  }
}

/** Same format as the entry layer's `formatTimestamp`. Domain code does not import from entry. */
function formatTimestamp(): string {
  return new Date().toISOString().replace('T', ' ').substring(0, 19);
}

// fallow-ignore-next-line complexity
export async function refreshCapabilities(
  deps: RefreshCapabilitiesDeps,
  event: RefreshCapabilitiesEvent
): Promise<void> {
  const log = deps.log ?? console.log;
  const warn = deps.warn ?? console.warn;
  log(`[${formatTimestamp()}] 🔄 Manual capabilities refresh requested`);
  const outcome = await deps.capabilities.refresh();
  const batchId = event.batchId;
  if (!batchId) return;
  const report = capabilitiesOutcomeToReport(outcome);
  try {
    await reportRefreshResult(deps.report, batchId, report);
  } catch (error) {
    warn(
      `[${formatTimestamp()}] ⚠️  Capabilities refresh report failed: ${getErrorMessage(error)}`
    );
  }
}
