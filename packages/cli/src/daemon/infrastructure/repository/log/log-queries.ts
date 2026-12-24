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

export const clampLogLimit = (n = 100) => Math.max(1, Math.min(1000, Math.floor(n)));

const chatroomExpr = sql<string | null>`json_extract(${logEntries.metadataJson}, '$.chatroomId')`;
const roleExpr = sql<string | null>`json_extract(${logEntries.metadataJson}, '$.role')`;
const harnessExpr = sql<string | null>`json_extract(${logEntries.metadataJson}, '$.harness')`;

function filterClauses(input: LogFilter): SQL[] {
  const clauses: SQL[] = [];
  if (input.source) clauses.push(eq(logEntries.source, input.source));
  if (input.scope?.kind === 'chatroom') clauses.push(eq(chatroomExpr, input.scope.chatroomId));
  if (input.scope?.kind === 'daemon') clauses.push(isNull(chatroomExpr));
  if (input.role) clauses.push(eq(roleExpr, input.role));
  if (input.harness) {
    const harnessClause = or(
      eq(harnessExpr, input.harness),
      eq(logEntries.source, `harness:${input.harness}`)
    );
    if (harnessClause) clauses.push(harnessClause);
  }
  if (input.fromTimestamp !== undefined)
    clauses.push(gte(logEntries.timestamp, input.fromTimestamp));
  if (input.toTimestamp !== undefined) clauses.push(lte(logEntries.timestamp, input.toTimestamp));
  return clauses;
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

export function buildEventStreamQuery(db: NodeSQLiteDatabase, input: EventStreamQuery) {
  const payloadChatroomExpr = sql<
    string | null
  >`json_extract(${eventStreamEntries.payloadJson}, '$.chatroomId')`;
  const clauses = [eq(payloadChatroomExpr, input.chatroomId)];
  if (input.afterId !== undefined) clauses.push(gt(eventStreamEntries.id, input.afterId));
  if (input.beforeId !== undefined) clauses.push(lt(eventStreamEntries.id, input.beforeId));
  if (input.type) clauses.push(eq(eventStreamEntries.type, input.type));
  if (input.fromTimestamp !== undefined)
    clauses.push(gte(eventStreamEntries.timestamp, input.fromTimestamp));
  if (input.toTimestamp !== undefined)
    clauses.push(lte(eventStreamEntries.timestamp, input.toTimestamp));
  return db
    .select()
    .from(eventStreamEntries)
    .where(and(...clauses))
    .orderBy(desc(eventStreamEntries.id))
    .limit(clampLogLimit(input.limit));
}
