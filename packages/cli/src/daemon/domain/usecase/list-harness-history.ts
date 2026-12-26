import type { HarnessHistoryQuery } from '../entities/harness-history-query.js';
import type { HarnessStreamLine, HarnessStreamReader } from '../entities/harness-stream.js';

export type { HarnessStreamLine, HarnessStreamReader } from '../entities/harness-stream.js';

export type HarnessHistoryResult = {
  lines: HarnessStreamLine[];
};

export function listHarnessHistory(
  reader: HarnessStreamReader,
  input: HarnessHistoryQuery = {}
): HarnessHistoryResult {
  const lines = reader.listLines({
    harness: input.harness,
    limit: input.limit ?? 500,
  });
  return { lines };
}
