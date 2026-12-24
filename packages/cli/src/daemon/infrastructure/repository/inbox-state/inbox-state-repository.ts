import { and, asc, desc, eq, gt, like, type SQL } from 'drizzle-orm';
import type { NodeSQLiteDatabase } from 'drizzle-orm/node-sqlite';

import { inboxState } from './schema.js';

export interface InboxStateKey {
  /** Logical inbox family, e.g. `task` or a future inbox type. */
  inboxType: string;
  /** Instance scope, e.g. a chatroom ID or another stable owner key. */
  scopeKey: string;
}

export interface InboxStateRecord<TState = unknown> extends InboxStateKey {
  state: TState;
  createdAt: number;
  updatedAt: number;
}

export interface InboxStateQuery {
  inboxType?: string | undefined;
  scopeKey?: string | undefined;
  scopePrefix?: string | undefined;
  updatedAfter?: number | undefined;
  limit?: number | undefined;
}

type InboxStateRow = {
  inboxType: string;
  scopeKey: string;
  stateJson: string;
  createdAt: number;
  updatedAt: number;
};

const MAX_QUERY_LIMIT = 1_000;

function assertKeyPart(value: string, name: string): void {
  if (value.trim().length === 0) {
    throw new Error(`${name} cannot be empty`);
  }
}

function encodeState(state: unknown): string {
  const encoded = JSON.stringify(state);
  if (encoded === undefined) {
    throw new Error('Inbox state must be JSON serializable');
  }
  return encoded;
}

function decodeRow<TState>(row: InboxStateRow): InboxStateRecord<TState> {
  return {
    inboxType: row.inboxType,
    scopeKey: row.scopeKey,
    state: JSON.parse(row.stateJson) as TState,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function buildWhere(options: InboxStateQuery): SQL | undefined {
  const clauses: SQL[] = [];
  const add = <T>(value: T | undefined, build: (value: T) => SQL): void => {
    if (value !== undefined) clauses.push(build(value));
  };
  add(options.inboxType, (inboxType) => eq(inboxState.inboxType, inboxType));
  add(options.scopeKey, (scopeKey) => eq(inboxState.scopeKey, scopeKey));
  add(options.scopePrefix, (scopePrefix) => like(inboxState.scopeKey, `${scopePrefix}%`));
  add(options.updatedAfter, (updatedAfter) => gt(inboxState.updatedAt, updatedAfter));
  return clauses.length > 0 ? and(...clauses) : undefined;
}

export function getInboxState<TState>(
  db: NodeSQLiteDatabase,
  key: InboxStateKey
): InboxStateRecord<TState> | null {
  assertKeyPart(key.inboxType, 'inboxType');
  assertKeyPart(key.scopeKey, 'scopeKey');

  const row = db
    .select({
      inboxType: inboxState.inboxType,
      scopeKey: inboxState.scopeKey,
      stateJson: inboxState.stateJson,
      createdAt: inboxState.createdAt,
      updatedAt: inboxState.updatedAt,
    })
    .from(inboxState)
    .where(and(eq(inboxState.inboxType, key.inboxType), eq(inboxState.scopeKey, key.scopeKey)))
    .get();

  return row ? decodeRow<TState>(row) : null;
}

export function saveInboxState<TState>(
  db: NodeSQLiteDatabase,
  key: InboxStateKey,
  state: TState,
  updatedAt = Date.now()
): void {
  assertKeyPart(key.inboxType, 'inboxType');
  assertKeyPart(key.scopeKey, 'scopeKey');
  const stateJson = encodeState(state);

  db.insert(inboxState)
    .values({
      inboxType: key.inboxType,
      scopeKey: key.scopeKey,
      stateJson,
      createdAt: updatedAt,
      updatedAt,
    })
    .onConflictDoUpdate({
      target: [inboxState.inboxType, inboxState.scopeKey],
      set: { stateJson, updatedAt },
    })
    .run();
}

export function queryInboxState<TState = unknown>(
  db: NodeSQLiteDatabase,
  options: InboxStateQuery = {}
): InboxStateRecord<TState>[] {
  const limit = Math.min(Math.max(options.limit ?? MAX_QUERY_LIMIT, 1), MAX_QUERY_LIMIT);
  return db
    .select({
      inboxType: inboxState.inboxType,
      scopeKey: inboxState.scopeKey,
      stateJson: inboxState.stateJson,
      createdAt: inboxState.createdAt,
      updatedAt: inboxState.updatedAt,
    })
    .from(inboxState)
    .where(buildWhere(options))
    .orderBy(desc(inboxState.updatedAt), asc(inboxState.inboxType), asc(inboxState.scopeKey))
    .limit(limit)
    .all()
    .map((row) => decodeRow<TState>(row));
}

export function deleteInboxState(db: NodeSQLiteDatabase, key: InboxStateKey): void {
  assertKeyPart(key.inboxType, 'inboxType');
  assertKeyPart(key.scopeKey, 'scopeKey');
  db.delete(inboxState)
    .where(and(eq(inboxState.inboxType, key.inboxType), eq(inboxState.scopeKey, key.scopeKey)))
    .run();
}
