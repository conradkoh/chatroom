import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  isNotNull,
  isNull,
  like,
  lt,
  lte,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { NodeSQLiteDatabase } from 'drizzle-orm/node-sqlite';

import { eventStreamEntries, logEntries } from './schema.js';
import type { EventStreamQuery } from '../../../domain/entities/event-stream-query.js';

/**
 * Rows the query selects: one chatroom, or the daemon-scoped rows that carry no
 * `chatroomId` metadata. One named union keeps "both scopes at once" out of the
 * type, so a caller cannot pick a winner by accident. Omit `scope` for all rows.
 */
export type LogScope = { kind: 'chatroom'; chatroomId: string } | { kind: 'daemon' };

export type LogFilter = {
  source?: string | undefined;
  scope?: LogScope | undefined;
  role?: string | undefined;
  harness?: string | undefined;
  fromTimestamp?: number | undefined;
  toTimestamp?: number | undefined;
};

const clampLogLimit = (n = 100) => Math.max(1, Math.min(1000, Math.floor(n)));

const chatroomExpr = sql<string | null>`json_extract(${logEntries.metadataJson}, '$.chatroomId')`;
const roleExpr = sql<string | null>`json_extract(${logEntries.metadataJson}, '$.role')`;
const harnessExpr = sql<string | null>`json_extract(${logEntries.metadataJson}, '$.harness')`;
const eventStreamChatroomExpr = sql<
  string | null
>`json_extract(${eventStreamEntries.payloadJson}, '$.chatroomId')`;

function stringClause(value: string | undefined, build: (value: string) => SQL): SQL[] {
  return value ? [build(value)] : [];
}

function numberClause(value: number | undefined, build: (value: number) => SQL): SQL[] {
  return value !== undefined ? [build(value)] : [];
}

function scopeClause(scope?: LogScope): SQL[] {
  if (scope === undefined) return [];
  return [scope.kind === 'chatroom' ? eq(chatroomExpr, scope.chatroomId) : isNull(chatroomExpr)];
}

function harnessClause(harness?: string): SQL[] {
  if (!harness) return [];
  const clause = or(eq(harnessExpr, harness), eq(logEntries.source, `harness:${harness}`));
  return clause ? [clause] : [];
}

function filterClauses(input: LogFilter): SQL[] {
  return [
    ...stringClause(input.source, (source) => eq(logEntries.source, source)),
    ...scopeClause(input.scope),
    ...stringClause(input.role, (role) => eq(roleExpr, role)),
    ...harnessClause(input.harness),
    ...numberClause(input.fromTimestamp, (ts) => gte(logEntries.timestamp, ts)),
    ...numberClause(input.toTimestamp, (ts) => lte(logEntries.timestamp, ts)),
  ];
}

export function buildAfterIdQuery(
  db: NodeSQLiteDatabase,
  input: LogFilter & { afterId?: number | undefined; limit?: number | undefined }
) {
  const clauses = [gt(logEntries.id, input.afterId ?? 0), ...filterClauses(input)];
  return db
    .select()
    .from(logEntries)
    .where(and(...clauses))
    .orderBy(asc(logEntries.id))
    .limit(clampLogLimit(input.limit));
}

export function buildHistoryQuery(
  db: NodeSQLiteDatabase,
  input: LogFilter & { beforeId?: number | undefined; limit?: number | undefined }
) {
  const clauses = [
    ...(input.beforeId ? [lt(logEntries.id, input.beforeId)] : []),
    ...filterClauses(input),
  ];
  return db
    .select()
    .from(logEntries)
    .where(clauses.length > 0 ? and(...clauses) : undefined)
    .orderBy(desc(logEntries.id))
    .limit(clampLogLimit(input.limit));
}

export function buildDimensionQueries(
  db: NodeSQLiteDatabase,
  chatroomId: string,
  range: { fromTimestamp: number; toTimestamp: number },
  limit?: number | undefined
) {
  const windowClauses = [
    eq(chatroomExpr, chatroomId),
    gte(logEntries.timestamp, range.fromTimestamp),
    lte(logEntries.timestamp, range.toTimestamp),
  ];
  const effectiveLimit = clampLogLimit(limit);
  return {
    roles: db
      .selectDistinct({ v: roleExpr })
      .from(logEntries)
      .where(and(...windowClauses, isNotNull(roleExpr)))
      .orderBy(asc(roleExpr))
      .limit(effectiveLimit),
    harnesses: db
      .selectDistinct({ v: harnessExpr })
      .from(logEntries)
      .where(and(...windowClauses, isNotNull(harnessExpr)))
      .orderBy(asc(harnessExpr))
      .limit(effectiveLimit),
    sources: db
      .selectDistinct({ source: logEntries.source })
      .from(logEntries)
      .where(and(...windowClauses, like(logEntries.source, 'harness:%')))
      .orderBy(asc(logEntries.source))
      .limit(effectiveLimit),
  };
}

export function buildDistinctSourcesQuery(db: NodeSQLiteDatabase, limit = 100) {
  return db
    .selectDistinct({ source: logEntries.source })
    .from(logEntries)
    .orderBy(asc(logEntries.source))
    .limit(clampLogLimit(limit));
}

function eventStreamClauses(input: EventStreamQuery): SQL[] {
  return [
    eq(eventStreamChatroomExpr, input.chatroomId),
    ...numberClause(input.afterId, (id) => gt(eventStreamEntries.id, id)),
    ...numberClause(input.beforeId, (id) => lt(eventStreamEntries.id, id)),
    ...stringClause(input.type, (type) => eq(eventStreamEntries.type, type)),
    ...numberClause(input.fromTimestamp, (ts) => gte(eventStreamEntries.timestamp, ts)),
    ...numberClause(input.toTimestamp, (ts) => lte(eventStreamEntries.timestamp, ts)),
  ];
}

export function buildEventStreamQuery(db: NodeSQLiteDatabase, input: EventStreamQuery) {
  return db
    .select()
    .from(eventStreamEntries)
    .where(and(...eventStreamClauses(input)))
    .orderBy(desc(eventStreamEntries.id))
    .limit(clampLogLimit(input.limit));
}
