/**
 * `daemon.reportRepositoryLedger` command — start one background snapshot job and return.
 */

export interface RepositoryLedgerSnapshotPort {
  serveSnapshot(input: { requestId: string; rescan: boolean }): unknown;
}

export interface ReportRepositoryLedgerDeps {
  /** Resolved per call because the ledger service is created on first use. */
  ledger(): RepositoryLedgerSnapshotPort;
}

export interface ReportRepositoryLedgerEvent {
  requestId: string;
  rescan: boolean;
}

export function reportRepositoryLedger(
  deps: ReportRepositoryLedgerDeps,
  event: ReportRepositoryLedgerEvent
): void {
  // Not awaited: the job runs in the background. serveSnapshot starts it synchronously and never
  // throws. 'duplicate' means a job for this requestId is already running, so there is nothing to do.
  deps.ledger().serveSnapshot({ requestId: event.requestId, rescan: event.rescan });
}
