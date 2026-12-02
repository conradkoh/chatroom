/**
 * The terminal decision for the harness/model refresh control, kept out of React
 * so the precedence (failure → partial → empty → success) is directly testable.
 *
 * `skipped_no_changes` is the per-machine status, not a batch status; the batch
 * aggregate never takes it, but accepting it keeps this function total over
 * either input.
 */
export type CapabilitiesRefreshAggregateStatus =
  'pending' | 'completed' | 'skipped_no_changes' | 'partial' | 'failed';

export type CapabilitiesRefreshDecision =
  { kind: 'tick' } | { kind: 'hint'; tone: 'muted' | 'warn' | 'err'; text: string };

const GENERIC_FAILURE = 'Discovery failed.';

function failureDecision(errorMessage: string | undefined): CapabilitiesRefreshDecision {
  return { kind: 'hint', tone: 'err', text: errorMessage ?? GENERIC_FAILURE };
}

function emptyHarnessDecision(harnessLabel: string): CapabilitiesRefreshDecision {
  return {
    kind: 'hint',
    tone: 'warn',
    text: `No ${harnessLabel} models found. Update the daemon or check its login.`,
  };
}

function terminalDecision(input: {
  aggregateStatus: CapabilitiesRefreshAggregateStatus;
  modelCount: number | undefined;
  harnessLabel: string;
  errorMessage?: string | undefined;
}): CapabilitiesRefreshDecision {
  if (input.aggregateStatus === 'failed') return failureDecision(input.errorMessage);
  if (input.aggregateStatus === 'partial') {
    return { kind: 'hint', tone: 'warn', text: 'Finished with errors.' };
  }
  if (input.modelCount === 0) return emptyHarnessDecision(input.harnessLabel);
  return { kind: 'tick' };
}

export function deriveCapabilitiesRefreshHint(input: {
  aggregateStatus: CapabilitiesRefreshAggregateStatus;
  /** Post-write-policy count for the selected harness; undefined when unknown. */
  modelCount: number | undefined;
  /** Display label for the selected harness, e.g. "Codex (SDK)". */
  harnessLabel: string;
  errorMessage?: string | undefined;
}): CapabilitiesRefreshDecision | null {
  if (input.aggregateStatus === 'pending') return null;
  return terminalDecision(input);
}
