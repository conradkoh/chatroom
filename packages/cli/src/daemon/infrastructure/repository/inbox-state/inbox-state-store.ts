import type { SqliteConnection } from '../sqlite/drizzle-client.js';
import { openInboxStateDatabase } from './open-database.js';
import {
  deleteInboxState,
  getInboxState,
  queryInboxState,
  saveInboxState,
} from './inbox-state-repository.js';
import type { InboxStateKey, InboxStateQuery, InboxStateRecord } from './inbox-state-repository.js';

export type { InboxStateKey, InboxStateQuery, InboxStateRecord } from './inbox-state-repository.js';

export interface InboxStateStore {
  get<TState = unknown>(key: InboxStateKey): InboxStateRecord<TState> | null;
  save<TState>(key: InboxStateKey, state: TState, updatedAt?: number): void;
  query<TState = unknown>(options?: InboxStateQuery): InboxStateRecord<TState>[];
  delete(key: InboxStateKey): void;
  close(): void;
}

export function createInboxStateStore(dbPath: string): InboxStateStore {
  const connection: SqliteConnection = openInboxStateDatabase(dbPath);

  return {
    get: <TState = unknown>(key: InboxStateKey) => getInboxState<TState>(connection.db, key),
    save: <TState>(key: InboxStateKey, state: TState, updatedAt?: number) =>
      saveInboxState(connection.db, key, state, updatedAt),
    query: <TState = unknown>(options?: InboxStateQuery) =>
      queryInboxState<TState>(connection.db, options),
    delete: (key: InboxStateKey) => deleteInboxState(connection.db, key),
    close: () => connection.close(),
  };
}
