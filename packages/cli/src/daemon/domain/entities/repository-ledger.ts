/** Pure repository-ledger shapes shared by the ledger use case and its adapters. */

export type RootScanStatus = 'ok' | 'missing' | 'unreadable';

export type LedgerRepository = {
  path: string;
  name: string;
  root: string;
  branch: string | null;
  remoteUrl: string | null;
};

export type RepositoryRootStatus = {
  path: string;
  status: RootScanStatus;
  repositoryCount: number;
};

export type RepositoryScanResult = {
  repositories: LedgerRepository[];
  roots: RepositoryRootStatus[];
  truncated: boolean;
};

export interface LedgerEntry extends LedgerRepository {
  discoveredAt: number;
}

export interface StoredLedger {
  version: 1;
  generatedAt: number;
  roots: string[];
  rootStatuses: RepositoryRootStatus[];
  truncated: boolean;
  entries: LedgerEntry[];
}

export interface RepositoryLedgerStore {
  read(): Promise<StoredLedger | null>;
  write(ledger: StoredLedger): Promise<void>;
  clear(): Promise<void>;
}

export type LedgerRequestId = string;
