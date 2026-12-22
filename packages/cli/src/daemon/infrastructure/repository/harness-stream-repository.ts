import type { HarnessStreamReader } from '../../domain/entities/harness-stream.js';
import type { PersistenceStore } from '../persistence/persistence-store.js';

export type HarnessStreamRepository = HarnessStreamReader;

export function createHarnessStreamRepository(
  persistence: PersistenceStore
): HarnessStreamRepository {
  return {
    listLines: (opts) => persistence.listHarnessStreamLines(opts),
  };
}

export function createEmptyHarnessStreamRepository(): HarnessStreamRepository {
  return { listLines: () => [] };
}
