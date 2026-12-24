import type { EventStreamQuery } from '../../../domain/entities/event-stream-query.js';
import type {
  ChatroomEventRecord,
  EventStreamEntry,
} from '../../../domain/entities/event-stream-entry.js';
import type { LogDimensionsQuery } from '../../../domain/entities/log-dimensions-query.js';
import type {
  LogDimensions,
  LogEntry,
  LogHistoryReader,
  StoredLogEntry,
} from '../../../domain/entities/log-history.js';
import {
  buildAfterIdQuery,
  buildDimensionQueries,
  buildDistinctSourcesQuery,
  buildEventStreamQuery,
  buildHistoryQuery,
} from './log-queries.js';
import type { LogDatabase } from './open-log-database.js';
import { eventStreamEntries, logEntries } from './schema.js';

/**
 * Filters for daemon-scoped history. Named rather than positional: the
 * chatroom-scoped `queryHistory` argument order has no `chatroomId` slot here,
 * so a copied positional call would silently shift every filter by one.
 */
export type DaemonHistoryQuery = {
  beforeId?: number | undefined;
  limit?: number | undefined;
  source?: string | undefined;
  role?: string | undefined;
  harness?: string | undefined;
  fromTimestamp?: number | undefined;
  toTimestamp?: number | undefined;
};

export type LogRepository = LogHistoryReader & {
  appendBatch(entries: LogEntry[]): void;
  /** Daemon-scoped history: entries that carry no `chatroomId` metadata. */
  queryDaemonHistory(filter?: DaemonHistoryQuery): StoredLogEntry[];
  listDimensions(input: LogDimensionsQuery): LogDimensions;
  writeChatroomEvent(event: ChatroomEventRecord): EventStreamEntry;
  queryEventStream(input: EventStreamQuery): EventStreamEntry[];
};

const mapRow = (row: typeof logEntries.$inferSelect): StoredLogEntry => ({
  id: Number(row.id),
  timestamp: Number(row.timestamp),
  level: row.level as LogEntry['level'],
  source: row.source,
  ...(row.stream ? { stream: row.stream as LogEntry['stream'] } : {}),
  message: row.message,
  ...(row.metadataJson ? { metadata: JSON.parse(row.metadataJson) } : {}),
});

/** The chatroom scope of a positional query: absent id means every chatroom. */
const chatroomScope = (chatroomId?: string) =>
  chatroomId === undefined || chatroomId === ''
    ? undefined
    : ({ kind: 'chatroom', chatroomId } as const);

export function createLogRepository(database: LogDatabase): LogRepository {
  const { db } = database;
  return {
    appendBatch(entries: LogEntry[]): void {
      if (!entries.length) return;
      db.transaction((tx) => {
        for (const e of entries) {
          tx.insert(logEntries)
            .values({
              timestamp: e.timestamp,
              level: e.level,
              source: e.source,
              stream: e.stream ?? null,
              message: e.message,
              metadataJson: e.metadata ? JSON.stringify(e.metadata) : null,
            })
            .run();
        }
      });
    },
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
      return buildAfterIdQuery(db, {
        afterId,
        limit,
        source,
        scope: chatroomScope(chatroomId),
        role,
        harness,
        fromTimestamp,
        toTimestamp,
      })
        .all()
        .map(mapRow);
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
      return buildHistoryQuery(db, {
        beforeId,
        limit,
        source,
        scope: chatroomScope(chatroomId),
        role,
        harness,
        fromTimestamp,
        toTimestamp,
      })
        .all()
        .map(mapRow)
        .reverse();
    },
    queryDaemonHistory(filter: DaemonHistoryQuery = {}): StoredLogEntry[] {
      return buildHistoryQuery(db, { ...filter, scope: { kind: 'daemon' } })
        .all()
        .map(mapRow)
        .reverse();
    },
    listSources(limit = 100): string[] {
      return buildDistinctSourcesQuery(db, limit)
        .all()
        .map((row) => row.source);
    },
    listDimensions(input: LogDimensionsQuery): LogDimensions {
      const queries = buildDimensionQueries(db, input.chatroomId, input, input.limit);
      const roles = queries.roles.all().map((r) => r.v as string);
      const meta = queries.harnesses.all().map((r) => r.v as string);
      const source = queries.sources.all().map((r) => r.source.slice('harness:'.length));
      return { roles, harnesses: [...new Set([...meta, ...source])].sort() };
    },
    writeChatroomEvent(event: ChatroomEventRecord): EventStreamEntry {
      const result = db
        .insert(eventStreamEntries)
        .values({
          timestamp: event.timestamp,
          type: event.type,
          payloadJson: JSON.stringify(event),
        })
        .run();
      return {
        id: Number(result.lastInsertRowid),
        timestamp: event.timestamp,
        type: event.type,
        payload: event,
      };
    },
    queryEventStream(input: EventStreamQuery): EventStreamEntry[] {
      return buildEventStreamQuery(db, input)
        .all()
        .reverse()
        .map((row) => ({
          id: Number(row.id),
          timestamp: Number(row.timestamp),
          type: row.type,
          payload: JSON.parse(row.payloadJson) as ChatroomEventRecord,
        }));
    },
  };
}
