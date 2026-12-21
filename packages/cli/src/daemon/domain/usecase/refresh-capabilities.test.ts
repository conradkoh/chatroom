import { describe, expect, it, vi } from 'vitest';

import { refreshCapabilities, type RefreshCapabilitiesDeps } from './refresh-capabilities.js';
import type { RefreshMachineCapabilitiesOutcome } from './refresh-machine-capabilities.js';

function createDeps(outcome: RefreshMachineCapabilitiesOutcome) {
  const reportCapabilitiesRefreshResult = vi.fn(async () => undefined);
  const deps: RefreshCapabilitiesDeps = {
    capabilities: { refresh: vi.fn(async () => outcome) },
    report: { reportCapabilitiesRefreshResult },
    log: () => {},
    warn: () => {},
  };
  return { deps, reportCapabilitiesRefreshResult };
}

describe('refreshCapabilities', () => {
  it('reports completed with the per-harness model counts for a pushed refresh', async () => {
    const { deps, reportCapabilitiesRefreshResult } = createDeps({
      kind: 'pushed',
      modelCounts: { 'codex-sdk': 61 },
    });

    await refreshCapabilities(deps, { batchId: 'batch-1' });

    expect(reportCapabilitiesRefreshResult).toHaveBeenCalledWith({
      batchId: 'batch-1',
      status: 'completed',
      errorMessage: undefined,
      modelCounts: { 'codex-sdk': 61 },
    });
  });

  it('reports skipped_no_changes with no counts or error message', async () => {
    const { deps, reportCapabilitiesRefreshResult } = createDeps({ kind: 'skipped_no_changes' });

    await refreshCapabilities(deps, { batchId: 'batch-2' });

    expect(reportCapabilitiesRefreshResult).toHaveBeenCalledWith({
      batchId: 'batch-2',
      status: 'skipped_no_changes',
      errorMessage: undefined,
      modelCounts: undefined,
    });
  });

  it('reports failed with the refresh failure message', async () => {
    const { deps, reportCapabilitiesRefreshResult } = createDeps({
      kind: 'failed',
      message: 'catalog unreachable',
    });

    await refreshCapabilities(deps, { batchId: 'batch-3' });

    expect(reportCapabilitiesRefreshResult).toHaveBeenCalledWith({
      batchId: 'batch-3',
      status: 'failed',
      errorMessage: 'catalog unreachable',
      modelCounts: undefined,
    });
  });

  it('reports failed with the config-unavailable message for a noop refresh', async () => {
    const { deps, reportCapabilitiesRefreshResult } = createDeps({ kind: 'noop' });

    await refreshCapabilities(deps, { batchId: 'batch-4' });

    expect(reportCapabilitiesRefreshResult).toHaveBeenCalledWith({
      batchId: 'batch-4',
      status: 'failed',
      errorMessage: 'Daemon configuration unavailable',
      modelCounts: undefined,
    });
  });

  it('skips the report when the command carries no batchId', async () => {
    const { deps, reportCapabilitiesRefreshResult } = createDeps({
      kind: 'pushed',
      modelCounts: { 'codex-sdk': 61 },
    });

    await refreshCapabilities(deps, {});

    expect(reportCapabilitiesRefreshResult).not.toHaveBeenCalled();
  });
});
