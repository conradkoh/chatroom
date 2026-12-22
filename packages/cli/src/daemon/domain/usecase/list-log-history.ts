import type { LogHistoryQuery } from '../entities/log-history-query.js';
import type { LogDimensions, LogHistoryReader, StoredLogEntry } from '../entities/log-history.js';

export type { LogDimensions, LogHistoryReader, StoredLogEntry } from '../entities/log-history.js';

export type LogHistoryResult = { entries: StoredLogEntry[] };
export function listLogHistory(reader: LogHistoryReader, input: LogHistoryQuery): LogHistoryResult {
  const limit = input.limit ?? 500;
  const entries =
    input.afterId !== undefined
      ? reader.queryAfterId(
          input.afterId,
          limit,
          input.source,
          input.chatroomId,
          input.role,
          input.harness,
          input.fromTimestamp,
          input.toTimestamp
        )
      : reader.queryHistory(
          input.beforeId,
          limit,
          input.source,
          input.chatroomId,
          input.role,
          input.harness,
          input.fromTimestamp,
          input.toTimestamp
        );
  return { entries };
}
export function listLogDimensions(
  reader: LogHistoryReader & {
    listDimensions?: ((chatroomId: string, limit?: number) => LogDimensions) | undefined;
  },
  chatroomId: string,
  limit = 100
): LogDimensions {
  return reader.listDimensions
    ? reader.listDimensions(chatroomId, limit)
    : { roles: [], harnesses: [] };
}
export function listLogSources(reader: LogHistoryReader, limit = 100): { sources: string[] } {
  return { sources: reader.listSources(limit) };
}
