import type { DatabaseSync } from 'node:sqlite';

import {
  buildAfterIdQuery,
  buildDimensionQueries,
  buildHistoryQuery,
  clampLogLimit,
  type SqlQuery,
} from './log-queries.js';
import type { EventStreamQuery } from '../../daemon/domain/entities/event-stream-query.js';
import type { LogDimensionsQuery } from '../../daemon/domain/entities/log-dimensions-query.js';

type LogEntryRow = {
  id: number | bigint;
  timestamp: number | bigint;
  level: string;
  source: string;
  stream?: string | null | undefined;
  message: string;
  metadata_json?: string | null | undefined;
};
type StringValueRow = { v: string | null };
type SourceRow = { source: string };
type EventStreamEntryRow = {
  id: number | bigint;
  timestamp: number | bigint;
  type: string;
  payload_json: string;
};

export type LogEntry = {
  timestamp: number;
  level: 'debug' | 'info' | 'warn' | 'error';
  source: string;
  stream?: 'stdout' | 'stderr' | undefined;
  message: string;
  metadata?: Record<string, unknown> | undefined;
};
export type StoredLogEntry = LogEntry & { id: number };
export type LogQuery = {
  afterId?: number | undefined;
  beforeId?: number | undefined;
  source?: string | undefined;
  chatroomId?: string | undefined;
  role?: string | undefined;
  harness?: string | undefined;
  fromTimestamp?: number | undefined;
  toTimestamp?: number | undefined;
  limit?: number | undefined;
};
export type LogDimensions = { roles: string[]; harnesses: string[] };
export type ChatroomEventRecord = Record<string, unknown> & {
  type: string;
  timestamp: number;
};
export type EventStreamEntry = {
  id: number;
  timestamp: number;
  type: string;
  payload: ChatroomEventRecord;
};
const map = (row: LogEntryRow): StoredLogEntry => ({
  id: Number(row.id),
  timestamp: Number(row.timestamp),
  level: row.level as LogEntry['level'],
  source: row.source,
  ...(row.stream ? { stream: row.stream as LogEntry['stream'] } : {}),
  message: row.message,
  ...(row.metadata_json ? { metadata: JSON.parse(row.metadata_json) } : {}),
});
export function appendBatch(db: DatabaseSync, entries: LogEntry[]): void {
  if (!entries.length) return;
  db.exec('BEGIN');
  try {
    const stmt = db.prepare(
      'INSERT INTO log_entries(timestamp,level,source,stream,message,metadata_json) VALUES(?,?,?,?,?,?)'
    );
    for (const e of entries)
      stmt.run(
        e.timestamp,
        e.level,
        e.source,
        e.stream ?? null,
        e.message,
        e.metadata ? JSON.stringify(e.metadata) : null
      );
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function appendChatroomEvent(
  db: DatabaseSync,
  event: ChatroomEventRecord
): EventStreamEntry {
  const result = db
    .prepare('INSERT INTO event_stream_entries(timestamp,type,payload_json) VALUES(?,?,?)')
    .run(event.timestamp, event.type, JSON.stringify(event));
  return {
    id: Number(result.lastInsertRowid),
    timestamp: event.timestamp,
    type: event.type,
    payload: event,
  };
}
export function queryEventStream(db: DatabaseSync, input: EventStreamQuery): EventStreamEntry[] {
  const filters = [
    "AND json_extract(payload_json, '$.chatroomId') = ?",
    input.afterId !== undefined ? 'AND id > ?' : '',
    input.beforeId !== undefined ? 'AND id < ?' : '',
    input.type ? 'AND type = ?' : '',
    input.fromTimestamp !== undefined ? 'AND timestamp >= ?' : '',
    input.toTimestamp !== undefined ? 'AND timestamp <= ?' : '',
  ].join(' ');
  const values = [
    input.chatroomId,
    ...(input.afterId !== undefined ? [input.afterId] : []),
    ...(input.beforeId !== undefined ? [input.beforeId] : []),
    ...(input.type ? [input.type] : []),
    ...(input.fromTimestamp !== undefined ? [input.fromTimestamp] : []),
    ...(input.toTimestamp !== undefined ? [input.toTimestamp] : []),
    clampLogLimit(input.limit),
  ];
  const rows = db
    .prepare(`SELECT * FROM event_stream_entries WHERE 1=1 ${filters} ORDER BY id DESC LIMIT ?`)
    .all(...values) as EventStreamEntryRow[];
  return rows.reverse().map((row) => ({
    id: Number(row.id),
    timestamp: Number(row.timestamp),
    type: row.type,
    payload: JSON.parse(row.payload_json) as ChatroomEventRecord,
  }));
}
function selectEntries(db: DatabaseSync, query: SqlQuery): StoredLogEntry[] {
  return (db.prepare(query.sql).all(...query.params) as LogEntryRow[]).map(map);
}
/** The chatroom scope of a positional query: absent id means every chatroom. */
const chatroomScope = (chatroomId?: string) =>
  chatroomId === undefined || chatroomId === ''
    ? undefined
    : ({ kind: 'chatroom', chatroomId } as const);

export function queryAfterId(
  db: DatabaseSync,
  afterId = 0,
  limit = 100,
  source?: string,
  chatroomId?: string,
  role?: string,
  harness?: string,
  fromTimestamp?: number,
  toTimestamp?: number
): StoredLogEntry[] {
  const query = buildAfterIdQuery({
    afterId,
    limit,
    source,
    scope: chatroomScope(chatroomId),
    role,
    harness,
    fromTimestamp,
    toTimestamp,
  });
  return selectEntries(db, query);
}
export function queryHistory(
  db: DatabaseSync,
  beforeId?: number,
  limit = 100,
  source?: string,
  chatroomId?: string,
  role?: string,
  harness?: string,
  fromTimestamp?: number,
  toTimestamp?: number
): StoredLogEntry[] {
  const query = buildHistoryQuery({
    beforeId,
    limit,
    source,
    scope: chatroomScope(chatroomId),
    role,
    harness,
    fromTimestamp,
    toTimestamp,
  });
  return selectEntries(db, query).reverse();
}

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

/** Daemon-scoped history: entries with no `chatroomId` metadata, newest last. */
export function queryDaemonHistory(
  db: DatabaseSync,
  filter: DaemonHistoryQuery = {}
): StoredLogEntry[] {
  const query = buildHistoryQuery({ ...filter, scope: { kind: 'daemon' } });
  return selectEntries(db, query).reverse();
}
export function listLogDimensions(db: DatabaseSync, input: LogDimensionsQuery): LogDimensions {
  const queries = buildDimensionQueries(input.chatroomId, input, input.limit);
  const values = (query: SqlQuery) =>
    (db.prepare(query.sql).all(...query.params) as StringValueRow[]).map((r) => r.v as string);
  const roles = values(queries.roles);
  const meta = values(queries.harnesses);
  const source = values(queries.sources);
  return { roles, harnesses: [...new Set([...meta, ...source])].sort() };
}
export function listDistinctSources(db: DatabaseSync, limit = 100): string[] {
  return (
    db
      .prepare('SELECT DISTINCT source FROM log_entries ORDER BY source LIMIT ?')
      .all(clampLogLimit(limit)) as SourceRow[]
  ).map((r) => r.source);
}
