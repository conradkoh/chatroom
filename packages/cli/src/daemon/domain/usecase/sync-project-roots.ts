/**
 * `daemon.syncProjectRoots` command — start a coalesced repository ledger refresh without
 * stalling the command chain.
 */

import { getErrorMessage } from '../../../utils/convex-error.js';

export interface RepositoryLedgerRefreshPort {
  refresh(reason: 'roots-changed'): Promise<unknown>;
}

export interface SyncProjectRootsDeps {
  /** Resolved per call because the ledger service is created on first use. */
  ledger(): RepositoryLedgerRefreshPort;
  warn?: ((message: string) => void) | undefined;
}

/** Same format as the entry layer's `formatTimestamp`. Domain code does not import from entry. */
function formatTimestamp(): string {
  return new Date().toISOString().replace('T', ' ').substring(0, 19);
}

export function syncProjectRoots(deps: SyncProjectRootsDeps): void {
  const warn = deps.warn ?? console.warn;
  const warnFailed = (error: unknown) =>
    warn(`[${formatTimestamp()}] ⚠️  Repository ledger refresh failed: ${getErrorMessage(error)}`);
  // Not awaited: the inbox serializes command work, and a scan must never stall the chain.
  try {
    void deps.ledger().refresh('roots-changed').catch(warnFailed);
  } catch (error) {
    warnFailed(error);
  }
}
