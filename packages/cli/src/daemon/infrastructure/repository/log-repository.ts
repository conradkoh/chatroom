import type { DatabaseSync } from 'node:sqlite';

import {
  queryAfterId,
  queryDaemonHistory,
  queryHistory,
  listDistinctSources,
  listLogDimensions,
  appendChatroomEvent,
  queryEventStream,
  type ChatroomEventRecord,
  type DaemonHistoryQuery,
  type EventStreamEntry,
  type StoredLogEntry,
  type LogDimensions,
} from '../../../infrastructure/log-server/log-store.js';
import type { EventStreamQuery } from '../../domain/entities/event-stream-query.js';
import type { LogDimensionsQuery } from '../../domain/entities/log-dimensions-query.js';
import type { LogHistoryReader } from '../../domain/entities/log-history.js';

export type LogRepository = LogHistoryReader & {
  /** Daemon-scoped history: entries that carry no `chatroomId` metadata. */
  queryDaemonHistory(filter?: DaemonHistoryQuery): StoredLogEntry[];
  listDimensions(input: LogDimensionsQuery): LogDimensions;
  writeChatroomEvent(event: ChatroomEventRecord): EventStreamEntry;
  queryEventStream(input: EventStreamQuery): EventStreamEntry[];
};
export function createLogRepository(db: DatabaseSync): LogRepository {
  return {
    queryAfterId(
      afterId = 0,
      limit = 100,
      source?: string,
      chatroomId?: string,
      role?: string,
      harness?: string,
      fromTimestamp?: number,
      toTimestamp?: number
    ): StoredLogEntry[] {
      return queryAfterId(
        db,
        afterId,
        limit,
        source,
        chatroomId,
        role,
        harness,
        fromTimestamp,
        toTimestamp
      );
    },
    queryHistory(
      beforeId?: number,
      limit = 100,
      source?: string,
      chatroomId?: string,
      role?: string,
      harness?: string,
      fromTimestamp?: number,
      toTimestamp?: number
    ): StoredLogEntry[] {
      return queryHistory(
        db,
        beforeId,
        limit,
        source,
        chatroomId,
        role,
        harness,
        fromTimestamp,
        toTimestamp
      );
    },
    queryDaemonHistory(filter: DaemonHistoryQuery = {}): StoredLogEntry[] {
      return queryDaemonHistory(db, filter);
    },
    listSources(limit = 100): string[] {
      return listDistinctSources(db, limit);
    },
    listDimensions(input: LogDimensionsQuery): LogDimensions {
      return listLogDimensions(db, input);
    },
    writeChatroomEvent(event: ChatroomEventRecord): EventStreamEntry {
      return appendChatroomEvent(db, event);
    },
    queryEventStream(input: EventStreamQuery): EventStreamEntry[] {
      return queryEventStream(db, input);
    },
  };
}
