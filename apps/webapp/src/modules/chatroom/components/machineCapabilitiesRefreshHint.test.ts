import { describe, expect, it } from 'vitest';

import { deriveCapabilitiesRefreshHint } from './machineCapabilitiesRefreshHint';

const CODEX = { harnessLabel: 'Codex (SDK)' } as const;

describe('deriveCapabilitiesRefreshHint', () => {
  it('stays silent while the batch is pending', () => {
    expect(
      deriveCapabilitiesRefreshHint({ aggregateStatus: 'pending', modelCount: 0, ...CODEX })
    ).toBeNull();
  });

  it('shows the daemon error for a failed batch', () => {
    expect(
      deriveCapabilitiesRefreshHint({
        aggregateStatus: 'failed',
        modelCount: undefined,
        errorMessage: 'Codex model discovery returned no visible models.',
        ...CODEX,
      })
    ).toEqual({
      kind: 'hint',
      tone: 'err',
      text: 'Codex model discovery returned no visible models.',
    });
  });

  it('falls back to the generic failure copy', () => {
    expect(
      deriveCapabilitiesRefreshHint({ aggregateStatus: 'failed', modelCount: undefined, ...CODEX })
    ).toEqual({ kind: 'hint', tone: 'err', text: 'Discovery failed.' });
  });

  it('keeps the partial warning', () => {
    expect(
      deriveCapabilitiesRefreshHint({ aggregateStatus: 'partial', modelCount: 84, ...CODEX })
    ).toEqual({ kind: 'hint', tone: 'warn', text: 'Finished with errors.' });
  });

  it('warns when the selected harness has no models', () => {
    expect(
      deriveCapabilitiesRefreshHint({ aggregateStatus: 'completed', modelCount: 0, ...CODEX })
    ).toEqual({
      kind: 'hint',
      tone: 'warn',
      text: 'No Codex (SDK) models found. Update the daemon or check its login.',
    });
  });

  it('warns on a zero count after an unchanged batch too', () => {
    expect(
      deriveCapabilitiesRefreshHint({
        aggregateStatus: 'skipped_no_changes',
        modelCount: 0,
        ...CODEX,
      })
    ).toMatchObject({ kind: 'hint', tone: 'warn' });
  });

  it('shows the tick for a positive count', () => {
    expect(
      deriveCapabilitiesRefreshHint({ aggregateStatus: 'completed', modelCount: 84, ...CODEX })
    ).toEqual({ kind: 'tick' });
  });

  it('shows the tick when the count is unknown', () => {
    expect(
      deriveCapabilitiesRefreshHint({
        aggregateStatus: 'completed',
        modelCount: undefined,
        ...CODEX,
      })
    ).toEqual({ kind: 'tick' });
  });
});
