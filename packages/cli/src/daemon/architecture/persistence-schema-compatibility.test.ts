/**
 * Primary proof for the daemon SQLite ORM and repository-layer refactor.
 *
 * Each legacy database is created from frozen pre-refactor DDL text (copied
 * from the pre-refactor release, not imported from production). The test opens
 * each fixture through the refactored repository, checks every read, open-time
 * repair and reset, schema preservation, raw written columns, and Drizzle
 * schema parity.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { getTableConfig } from 'drizzle-orm/sqlite-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openDurableCoalescingStateStore } from '../infrastructure/repository/coalescing-outbox/index.js';
import * as coalescingSchema from '../infrastructure/repository/coalescing-outbox/schema.js';
import { openDurableFifoQueueStore } from '../infrastructure/repository/fifo-outbox/index.js';
import * as fifoSchema from '../infrastructure/repository/fifo-outbox/schema.js';
import { createInboxStateStore } from '../infrastructure/repository/inbox-state/index.js';
import * as inboxSchema from '../infrastructure/repository/inbox-state/schema.js';
import { createLogRepository } from '../infrastructure/repository/log/log-repository.js';
import { openLogDatabase } from '../infrastructure/repository/log/open-log-database.js';
import * as logSchema from '../infrastructure/repository/log/schema.js';
import {
  createHarnessStreamRepository,
  createPersistenceStore,
} from '../infrastructure/repository/persistence/index.js';
import * as persistenceSchema from '../infrastructure/repository/persistence/schema.js';
import { schemaMeta } from '../infrastructure/repository/sqlite/schema-meta.js';
import {
  createTaskHandoffRepository,
  createTaskStateRepository,
} from '../services/task-service/index.js';
// eslint-disable-next-line no-restricted-imports -- schema parity reads the production table configs
import * as taskHandoffSchema from '../services/task-service/infrastructure/repository/task-handoff/schema.js';
// eslint-disable-next-line no-restricted-imports -- schema parity reads the production table configs
import * as taskStateSchema from '../services/task-service/infrastructure/repository/task-state/schema.js';

const PERSISTENCE_DDL = [
  `CREATE TABLE schema_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE outbound_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_type TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX idx_outbound_events_type ON outbound_events(event_type)`,
  `CREATE INDEX idx_outbound_events_created ON outbound_events(created_at)`,
  `CREATE TABLE outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    outbound_event_id INTEGER NOT NULL,
    target TEXT NOT NULL DEFAULT 'convex',
    status TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (outbound_event_id) REFERENCES outbound_events(id)
  )`,
  `CREATE INDEX idx_outbox_status ON outbox(status)`,
];

const INBOX_DDL = [
  `CREATE TABLE schema_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE inbox_state (
    inbox_type TEXT NOT NULL,
    scope_key TEXT NOT NULL,
    state_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (inbox_type, scope_key)
  )`,
  `CREATE INDEX idx_inbox_state_type_updated
   ON inbox_state(inbox_type, updated_at DESC)`,
  `CREATE INDEX idx_inbox_state_updated
   ON inbox_state(updated_at DESC)`,
];

const FIFO_DDL = [
  `CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE fifo_outbox_entries (id INTEGER PRIMARY KEY AUTOINCREMENT, delivery_key TEXT NOT NULL, payload_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE INDEX idx_fifo_outbox_pending ON fifo_outbox_entries(delivery_key, status, id)`,
];

const COALESCING_DDL = [
  `CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE coalescing_outbox_entries (delivery_key TEXT PRIMARY KEY, payload_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE TABLE coalescing_outbox_quarantine (id INTEGER PRIMARY KEY AUTOINCREMENT, delivery_key TEXT NOT NULL, payload_json TEXT NOT NULL, last_error TEXT NOT NULL, quarantined_at INTEGER NOT NULL)`,
];

const TASK_STATE_DDL = [
  `CREATE TABLE task_state_tasks (
      task_id TEXT NOT NULL,
      role TEXT NOT NULL,
      chatroom_id TEXT NOT NULL,
      task_json TEXT NOT NULL,
      PRIMARY KEY (task_id, role)
    )`,
  `CREATE INDEX task_state_tasks_by_chatroom_role
      ON task_state_tasks (chatroom_id, role)`,
  `CREATE TABLE task_state_tombstones (
      task_key TEXT PRIMARY KEY,
      terminal_updated_at INTEGER NOT NULL
    )`,
  `CREATE TABLE task_state_attempts (
      task_key TEXT PRIMARY KEY,
      failures INTEGER NOT NULL,
      ladder_json TEXT,
      parked INTEGER NOT NULL
    )`,
  `CREATE TABLE task_state_markers (
      chatroom_id TEXT NOT NULL,
      role_key TEXT NOT NULL,
      role TEXT NOT NULL,
      task_id TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      PRIMARY KEY (chatroom_id, role_key)
    )`,
  `CREATE TABLE task_state_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )`,
  `CREATE TABLE task_state_projection_outbox (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      fact_json TEXT NOT NULL
    )`,
];

const TASK_HANDOFF_DDL = [
  `CREATE TABLE task_handoffs (
      chatroom_id TEXT NOT NULL,
      role TEXT NOT NULL,
      task_ids_json TEXT NOT NULL,
      next_task_id TEXT,
      target_role TEXT NOT NULL,
      handed_off_at INTEGER NOT NULL,
      PRIMARY KEY (chatroom_id, role)
    )`,
];

const LOG_DDL = [
  `CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE log_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp INTEGER NOT NULL,
    level TEXT NOT NULL,
    source TEXT NOT NULL,
    stream TEXT,
    message TEXT NOT NULL,
    metadata_json TEXT
  )`,
  `CREATE INDEX idx_log_entries_source_id ON log_entries(source, id)`,
  `CREATE INDEX idx_log_entries_chatroom_timestamp_id ON log_entries(json_extract(metadata_json, '$.chatroomId'), timestamp, id)`,
  `CREATE INDEX idx_log_entries_chatroom_role_timestamp_id ON log_entries(json_extract(metadata_json, '$.chatroomId'), json_extract(metadata_json, '$.role'), timestamp, id)`,
  `CREATE INDEX idx_log_entries_chatroom_harness_timestamp_id ON log_entries(json_extract(metadata_json, '$.chatroomId'), json_extract(metadata_json, '$.harness'), timestamp, id)`,
  `CREATE INDEX idx_log_entries_chatroom_source_timestamp_id ON log_entries(json_extract(metadata_json, '$.chatroomId'), source, timestamp, id)`,
  `CREATE TABLE event_stream_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp INTEGER NOT NULL,
    type TEXT NOT NULL,
    payload_json TEXT NOT NULL
  )`,
  `CREATE INDEX idx_event_stream_entries_timestamp_id ON event_stream_entries(timestamp, id)`,
  `CREATE INDEX idx_event_stream_entries_chatroom_id ON event_stream_entries(json_extract(payload_json, '$.chatroomId'), id)`,
];

type RawRow = Record<string, unknown>;

function createLegacyDatabase(
  path: string,
  ddl: readonly string[],
  seed: (db: DatabaseSync) => void
): void {
  const db = new DatabaseSync(path);
  try {
    for (const statement of ddl) db.exec(statement);
    seed(db);
  } finally {
    db.close();
  }
}

function rawRows(path: string, sql: string, ...params: unknown[]): RawRow[] {
  const db = new DatabaseSync(path);
  try {
    return (db.prepare(sql).all(...params) as RawRow[]).map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}

function sqliteMasterSnapshot(path: string): RawRow[] {
  return rawRows(
    path,
    `SELECT type, name, tbl_name FROM sqlite_master
     WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name`
  );
}

function schemaMetaRows(path: string): RawRow[] {
  return rawRows(path, 'SELECT key, value FROM schema_meta ORDER BY key');
}

function tempDbPath(name: string): string {
  return join(mkdtempSync(join(tmpdir(), `compat-${name}-`)), 'database.sqlite');
}

type DrizzleTable = Parameters<typeof getTableConfig>[0];

function assertDrizzleSchemaParity(dbPath: string, tables: readonly DrizzleTable[]): void {
  const db = new DatabaseSync(dbPath);
  try {
    for (const table of tables) {
      const config = getTableConfig(table);
      const info = db.prepare(`PRAGMA table_info("${config.name}")`).all() as {
        name: string;
        notnull: number;
        pk: number;
      }[];
      const pkColumns = new Set<string>();
      for (const column of config.columns) {
        if (column.primary) pkColumns.add(column.name);
      }
      for (const primaryKey of config.primaryKeys) {
        for (const column of primaryKey.columns) pkColumns.add(column.name);
      }
      expect(
        config.columns.map((column) => ({
          name: column.name,
          notNull: column.notNull,
          primaryKey: pkColumns.has(column.name),
        })),
        `${config.name} columns`
      ).toEqual(
        info.map((column) => ({
          name: column.name,
          // SQLite reports notnull=0 for PRIMARY KEY columns whose DDL omits
          // NOT NULL, though it still rejects nulls. Normalize those columns.
          notNull: column.notnull === 1 || column.pk > 0,
          primaryKey: column.pk > 0,
        }))
      );

      const indexNames = (
        db.prepare(`PRAGMA index_list("${config.name}")`).all() as { name: string }[]
      )
        .map((row) => row.name)
        .filter((name) => !name.startsWith('sqlite_autoindex_'))
        .sort();
      expect(
        config.indexes.map((index) => index.config.name).sort(),
        `${config.name} indexes`
      ).toEqual(indexNames);
    }
  } finally {
    db.close();
  }
}

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(5000);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('persistence pre-refactor database compatibility', () => {
  it('preserves schema, reads, writes, and Drizzle parity', () => {
    const path = tempDbPath('persistence');
    const heartbeat = { type: 'heartbeat' as const, machineId: 'm-1' };
    const harnessEvent = {
      type: 'harness.stream' as const,
      harness: 'h1',
      stream: 'stdout' as const,
      line: 'hello',
      timestamp: 42,
    };
    createLegacyDatabase(path, PERSISTENCE_DDL, (db) => {
      db.prepare("INSERT INTO schema_meta(key, value) VALUES('version', '1')").run();
      db.prepare(
        'INSERT INTO outbound_events(id, event_type, payload_json, created_at) VALUES(?, ?, ?, ?)'
      ).run(1, heartbeat.type, JSON.stringify(heartbeat), 100);
      db.prepare(
        'INSERT INTO outbound_events(id, event_type, payload_json, created_at) VALUES(?, ?, ?, ?)'
      ).run(2, harnessEvent.type, JSON.stringify(harnessEvent), 200);
      db.prepare(
        'INSERT INTO outbox(id, outbound_event_id, target, status, attempts, last_error, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(1, 1, 'convex', 'pending', 0, null, 100, 100);
      db.prepare(
        'INSERT INTO outbox(id, outbound_event_id, target, status, attempts, last_error, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(2, 2, 'convex', 'done', 1, 'old error', 200, 200);
    });
    const masterBefore = sqliteMasterSnapshot(path);

    const newEvent = { type: 'heartbeat' as const, machineId: 'm-2' };
    const store = createPersistenceStore(path);
    try {
      expect(store.listPendingOutbox()).toEqual([{ id: 1, outboundEventId: 1, target: 'convex' }]);
      expect(store.listHarnessStreamLines()).toEqual([harnessEvent]);
      expect(createHarnessStreamRepository(store).listLines()).toEqual([harnessEvent]);
      expect(store.listHarnessStreamLines({ harness: 'h1' })).toEqual([harnessEvent]);
      expect(store.listHarnessStreamLines({ harness: 'other' })).toEqual([]);
      store.append(newEvent);
    } finally {
      store.close();
    }

    expect(sqliteMasterSnapshot(path)).toEqual(masterBefore);
    expect(schemaMetaRows(path)).toEqual([{ key: 'version', value: '1' }]);
    expect(
      rawRows(
        path,
        'SELECT id, event_type, payload_json, created_at FROM outbound_events ORDER BY id'
      )
    ).toEqual([
      { id: 1, event_type: 'heartbeat', payload_json: JSON.stringify(heartbeat), created_at: 100 },
      {
        id: 2,
        event_type: 'harness.stream',
        payload_json: JSON.stringify(harnessEvent),
        created_at: 200,
      },
      { id: 3, event_type: 'heartbeat', payload_json: JSON.stringify(newEvent), created_at: 5000 },
    ]);
    expect(
      rawRows(
        path,
        'SELECT id, outbound_event_id, target, status, attempts, last_error, created_at, updated_at FROM outbox ORDER BY id'
      )
    ).toEqual([
      {
        id: 1,
        outbound_event_id: 1,
        target: 'convex',
        status: 'pending',
        attempts: 0,
        last_error: null,
        created_at: 100,
        updated_at: 100,
      },
      {
        id: 2,
        outbound_event_id: 2,
        target: 'convex',
        status: 'done',
        attempts: 1,
        last_error: 'old error',
        created_at: 200,
        updated_at: 200,
      },
      {
        id: 3,
        outbound_event_id: 3,
        target: 'convex',
        status: 'pending',
        attempts: 0,
        last_error: null,
        created_at: 5000,
        updated_at: 5000,
      },
    ]);
    assertDrizzleSchemaParity(path, [
      schemaMeta,
      persistenceSchema.outboundEvents,
      persistenceSchema.outboxRows,
    ]);
  });
});

describe('inbox-state pre-refactor database compatibility', () => {
  it('preserves schema, reads, writes, and Drizzle parity', () => {
    const path = tempDbPath('inbox');
    createLegacyDatabase(path, INBOX_DDL, (db) => {
      db.prepare("INSERT INTO schema_meta(key, value) VALUES('version', '1')").run();
      const insert = db.prepare(
        'INSERT INTO inbox_state(inbox_type, scope_key, state_json, created_at, updated_at) VALUES(?, ?, ?, ?, ?)'
      );
      insert.run('task', 'machine-1', '{"cursor":"a"}', 10, 10);
      insert.run('task', 'machine-2', '{"cursor":"b"}', 20, 20);
      insert.run('workspace', 'machine-1', '{"cursor":"c"}', 30, 30);
    });
    const masterBefore = sqliteMasterSnapshot(path);

    const store = createInboxStateStore(path);
    try {
      expect(store.get({ inboxType: 'task', scopeKey: 'machine-1' })).toEqual({
        inboxType: 'task',
        scopeKey: 'machine-1',
        state: { cursor: 'a' },
        createdAt: 10,
        updatedAt: 10,
      });
      expect(store.query({ inboxType: 'task' }).map((row) => row.scopeKey)).toEqual([
        'machine-2',
        'machine-1',
      ]);
      expect(store.query({ scopePrefix: 'machine-' })).toHaveLength(3);
      expect(store.query({ updatedAfter: 20 }).map((row) => row.inboxType)).toEqual(['workspace']);
      store.save({ inboxType: 'task', scopeKey: 'machine-1' }, { cursor: 'd' }, 40);
      store.save({ inboxType: 'workspace', scopeKey: 'machine-2' }, { cursor: 'e' });
      store.delete({ inboxType: 'task', scopeKey: 'machine-2' });
    } finally {
      store.close();
    }

    expect(sqliteMasterSnapshot(path)).toEqual(masterBefore);
    expect(schemaMetaRows(path)).toEqual([{ key: 'version', value: '1' }]);
    expect(
      rawRows(
        path,
        'SELECT inbox_type, scope_key, state_json, created_at, updated_at FROM inbox_state ORDER BY inbox_type, scope_key'
      )
    ).toEqual([
      {
        inbox_type: 'task',
        scope_key: 'machine-1',
        state_json: '{"cursor":"d"}',
        created_at: 10,
        updated_at: 40,
      },
      {
        inbox_type: 'workspace',
        scope_key: 'machine-1',
        state_json: '{"cursor":"c"}',
        created_at: 30,
        updated_at: 30,
      },
      {
        inbox_type: 'workspace',
        scope_key: 'machine-2',
        state_json: '{"cursor":"e"}',
        created_at: 5000,
        updated_at: 5000,
      },
    ]);
    assertDrizzleSchemaParity(path, [schemaMeta, inboxSchema.inboxState]);
  });
});

describe('fifo-outbox pre-refactor database compatibility', () => {
  it.each(['agent-lifecycle', 'file-tree-delta'] as const)(
    'resets in-flight rows, keeps no version row, and matches Drizzle for %s',
    (kind) => {
      const path = tempDbPath(`fifo-${kind}`);
      const journalId = `journal-${kind}`;
      createLegacyDatabase(path, FIFO_DDL, (db) => {
        db.prepare('INSERT INTO schema_meta(key, value) VALUES(?, ?)').run(
          'lifecycle_journal_id',
          journalId
        );
        const insert = db.prepare(
          'INSERT INTO fifo_outbox_entries(id, delivery_key, payload_json, status, attempts, last_error, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)'
        );
        insert.run(1, 'k1', '{"n":1}', 'pending', 0, null, 100, 100);
        insert.run(2, 'k1', '{"n":2}', 'in_flight', 1, 'boom', 200, 200);
        insert.run(3, 'k2', '{"n":3}', 'quarantined', 3, 'old', 300, 300);
      });
      const masterBefore = sqliteMasterSnapshot(path);

      const store = openDurableFifoQueueStore(path);
      try {
        expect(store.getOrCreateJournalId()).toBe(journalId);
        expect(store.listPendingKeys()).toEqual(['k1']);
        expect(store.listPendingForRecovery('k1')).toEqual([
          { id: 1, deliveryKey: 'k1', payloadJson: '{"n":1}', attempts: 0 },
          { id: 2, deliveryKey: 'k1', payloadJson: '{"n":2}', attempts: 1 },
        ]);
        expect(
          rawRows(
            path,
            'SELECT id, status, attempts, last_error, updated_at FROM fifo_outbox_entries WHERE id IN (1, 2) ORDER BY id'
          )
        ).toEqual([
          { id: 1, status: 'pending', attempts: 0, last_error: null, updated_at: 100 },
          { id: 2, status: 'pending', attempts: 1, last_error: 'boom', updated_at: 5000 },
        ]);

        expect(store.enqueue('k3', '{"n":4}')).toBe(4);
        expect(store.claimNextBatch('k1', 1)).toEqual([
          { id: 1, deliveryKey: 'k1', payloadJson: '{"n":1}', attempts: 1 },
        ]);
        store.markPendingRetry(2, new Error('retry'));
      } finally {
        store.close();
      }

      expect(sqliteMasterSnapshot(path)).toEqual(masterBefore);
      expect(schemaMetaRows(path)).toEqual([{ key: 'lifecycle_journal_id', value: journalId }]);
      expect(
        rawRows(
          path,
          'SELECT id, delivery_key, payload_json, status, attempts, last_error, created_at, updated_at FROM fifo_outbox_entries ORDER BY id'
        )
      ).toEqual([
        {
          id: 1,
          delivery_key: 'k1',
          payload_json: '{"n":1}',
          status: 'in_flight',
          attempts: 1,
          last_error: null,
          created_at: 100,
          updated_at: 5000,
        },
        {
          id: 2,
          delivery_key: 'k1',
          payload_json: '{"n":2}',
          status: 'pending',
          attempts: 1,
          last_error: 'Error: retry',
          created_at: 200,
          updated_at: 5000,
        },
        {
          id: 3,
          delivery_key: 'k2',
          payload_json: '{"n":3}',
          status: 'quarantined',
          attempts: 3,
          last_error: 'old',
          created_at: 300,
          updated_at: 300,
        },
        {
          id: 4,
          delivery_key: 'k3',
          payload_json: '{"n":4}',
          status: 'pending',
          attempts: 0,
          last_error: null,
          created_at: 5000,
          updated_at: 5000,
        },
      ]);
      assertDrizzleSchemaParity(path, [schemaMeta, fifoSchema.fifoOutboxEntries]);
    }
  );
});

describe('coalescing-outbox pre-refactor database compatibility', () => {
  it.each(['workspace-state', 'file-tree-checkpoint'] as const)(
    'resets in-flight rows, keeps no version row, and matches Drizzle for %s',
    (kind) => {
      const path = tempDbPath(`coalescing-${kind}`);
      const journalId = `journal-${kind}`;
      createLegacyDatabase(path, COALESCING_DDL, (db) => {
        db.prepare('INSERT INTO schema_meta(key, value) VALUES(?, ?)').run(
          'lifecycle_journal_id',
          journalId
        );
        const insert = db.prepare(
          'INSERT INTO coalescing_outbox_entries(delivery_key, payload_json, status, attempts, last_error, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?)'
        );
        insert.run('wd1', '{"revision":1}', 'pending', 3, null, 100, 100);
        insert.run('wd2', '{"revision":2}', 'in_flight', 2, 'old error', 200, 200);
        db.prepare(
          'INSERT INTO coalescing_outbox_quarantine(delivery_key, payload_json, last_error, quarantined_at) VALUES(?, ?, ?, ?)'
        ).run('wd-old', '{}', 'bad', 300);
      });
      const masterBefore = sqliteMasterSnapshot(path);

      const store = openDurableCoalescingStateStore(path);
      try {
        expect(store.getPending('wd1')).toEqual({ payloadJson: '{"revision":1}', attempts: 3 });
        expect(store.getPending('wd2')).toEqual({ payloadJson: '{"revision":2}', attempts: 2 });
        expect(store.getPending('missing')).toBeNull();
        expect(store.listPendingKeys().sort()).toEqual(['wd1', 'wd2']);
        expect(
          rawRows(
            path,
            'SELECT delivery_key, status, attempts, last_error, updated_at FROM coalescing_outbox_entries ORDER BY delivery_key'
          )
        ).toEqual([
          {
            delivery_key: 'wd1',
            status: 'pending',
            attempts: 3,
            last_error: null,
            updated_at: 100,
          },
          {
            delivery_key: 'wd2',
            status: 'pending',
            attempts: 2,
            last_error: 'old error',
            updated_at: 200,
          },
        ]);

        store.upsertPending('wd1', '{"revision":9}');
        store.upsertPending('wd3', '{"revision":3}');
        store.markPendingRetry('wd3', new Error('retry'));
        store.quarantine('wd3', '{"revision":3}', new Error('bad payload'));
        store.markDone('wd2');
      } finally {
        store.close();
      }

      expect(sqliteMasterSnapshot(path)).toEqual(masterBefore);
      expect(schemaMetaRows(path)).toEqual([{ key: 'lifecycle_journal_id', value: journalId }]);
      expect(
        rawRows(
          path,
          'SELECT delivery_key, payload_json, status, attempts, last_error, created_at, updated_at FROM coalescing_outbox_entries ORDER BY delivery_key'
        )
      ).toEqual([
        {
          delivery_key: 'wd1',
          payload_json: '{"revision":9}',
          status: 'pending',
          attempts: 3,
          last_error: null,
          created_at: 100,
          updated_at: 5000,
        },
        {
          delivery_key: 'wd3',
          payload_json: '{"revision":3}',
          status: 'pending',
          attempts: 1,
          last_error: 'Error: retry',
          created_at: 5000,
          updated_at: 5000,
        },
      ]);
      expect(
        rawRows(
          path,
          'SELECT id, delivery_key, payload_json, last_error, quarantined_at FROM coalescing_outbox_quarantine ORDER BY id'
        )
      ).toEqual([
        {
          id: 1,
          delivery_key: 'wd-old',
          payload_json: '{}',
          last_error: 'bad',
          quarantined_at: 300,
        },
        {
          id: 2,
          delivery_key: 'wd3',
          payload_json: '{"revision":3}',
          last_error: 'Error: bad payload',
          quarantined_at: 5000,
        },
      ]);
      assertDrizzleSchemaParity(path, [
        schemaMeta,
        coalescingSchema.coalescingOutboxEntries,
        coalescingSchema.coalescingOutboxQuarantine,
      ]);
    }
  );
});

describe('task-state pre-refactor database compatibility', () => {
  it('migrates version 1 task state to version 3 and matches Drizzle', () => {
    const path = tempDbPath('task-state');
    const task1 = {
      taskId: 'task-1',
      chatroomId: 'room-1',
      status: 'pending' as const,
      assignedTo: 'builder',
      updatedAt: 100,
      createdAt: 10,
      agentConfig: { role: 'builder', machineId: 'machine-1' },
    };
    const task2 = {
      taskId: 'task-2',
      chatroomId: 'room-1',
      status: 'pending' as const,
      assignedTo: 'planner',
      updatedAt: 110,
      createdAt: 20,
      agentConfig: { role: 'planner', machineId: 'machine-1' },
    };
    const taskCompleted = {
      taskId: 'task-completed',
      chatroomId: 'room-1',
      status: 'completed' as const,
      assignedTo: 'builder',
      updatedAt: 500,
      createdAt: 40,
      agentConfig: { role: 'builder', machineId: 'machine-1' },
    };
    createLegacyDatabase(path, TASK_STATE_DDL, (db) => {
      const insertTask = db.prepare(
        'INSERT INTO task_state_tasks(task_id, role, chatroom_id, task_json) VALUES(?, ?, ?, ?)'
      );
      insertTask.run('task-1', 'builder', 'room-1', JSON.stringify(task1));
      insertTask.run('task-2', 'planner', 'room-1', JSON.stringify(task2));
      insertTask.run('task-completed', 'builder', 'room-1', JSON.stringify(taskCompleted));
      insertTask.run(
        'task-closed',
        'builder',
        'room-1',
        JSON.stringify({ taskId: 'task-closed', status: 'closed', updatedAt: 450 })
      );
      db.prepare(
        'INSERT INTO task_state_tombstones(task_key, terminal_updated_at) VALUES(?, ?)'
      ).run('task-old:builder', 50);
      db.prepare(
        'INSERT INTO task_state_attempts(task_key, failures, ladder_json, parked) VALUES(?, ?, ?, ?)'
      ).run('task-1:builder', 2, '{"sessionRestarts":1}', 0);
      db.prepare(
        'INSERT INTO task_state_markers(chatroom_id, role_key, role, task_id, started_at) VALUES(?, ?, ?, ?, ?)'
      ).run('room-1', 'builder', 'builder', 'task-1', 300);
      db.prepare('INSERT INTO task_state_meta(key, value) VALUES(?, ?)').run('initialized', '1');
      db.prepare('INSERT INTO task_state_meta(key, value) VALUES(?, ?)').run(
        'projection_journal_id',
        'journal-task'
      );
      db.prepare('INSERT INTO task_state_projection_outbox(sequence, fact_json) VALUES(?, ?)').run(
        1,
        '{"machineId":"machine-1","taskId":"task-1","status":"pending","occurredAt":100,"assignedTo":"builder"}'
      );
    });

    const repository = createTaskStateRepository(path);
    try {
      expect(repository.isInitialized()).toBe(true);
      expect(repository.listAll().map((task) => task.taskId)).toEqual(['task-1', 'task-2']);
      expect(repository.getForRole('room-1', 'builder', 'task-1')).toMatchObject(task1);
      expect(repository.getForRole('room-1', 'builder', 'task-completed')).toMatchObject({
        status: 'completed',
        updatedAt: 500,
      });
      expect(repository.getForRole('room-1', 'builder', 'task-closed')).toBeNull();
      expect(repository.listForRole('room-1', 'planner').map((task) => task.taskId)).toEqual([
        'task-2',
      ]);
      expect(repository.failureCount('task-1:builder')).toBe(2);
      expect(repository.ladderEntry('task-1:builder')).toEqual({ sessionRestarts: 1 });
      expect(repository.isRedeliveryExhausted('task-1:builder')).toBe(false);
      expect(repository.listAttempts()).toEqual([
        {
          key: 'task-1:builder',
          failures: 2,
          ladder: { sessionRestarts: 1 },
          parked: false,
        },
      ]);
      expect(repository.getActiveTask('room-1', 'builder')).toEqual({
        chatroomId: 'room-1',
        role: 'builder',
        taskId: 'task-1',
        startedAt: 300,
      });
      expect(repository.listPendingSync()).toEqual([
        {
          machineId: 'machine-1',
          taskId: 'task-1',
          status: 'pending',
          updatedAt: 100,
          assignedTo: 'builder',
        },
      ]);

      expect(
        rawRows(path, 'SELECT task_id FROM task_state_tasks ORDER BY rowid').map(
          (row) => row.task_id
        )
      ).toEqual(['task-1', 'task-2', 'task-completed']);
      expect(
        rawRows(path, 'SELECT task_id, revision FROM task_state_sync_outbox ORDER BY rowid')
      ).toEqual([{ task_id: 'task-1', revision: 100 }]);
      expect(rawRows(path, 'SELECT key, value FROM task_state_meta ORDER BY key')).toEqual([
        { key: 'initialized', value: '1' },
        { key: 'schema_version', value: '3' },
      ]);
      expect(
        repository.upsert({
          ...task1,
          taskId: 'task-completed',
          updatedAt: 500,
        })
      ).toBe('stale');

      const newTask = {
        taskId: 'task-new',
        chatroomId: 'room-1',
        status: 'acknowledged' as const,
        assignedTo: 'builder',
        updatedAt: 600,
        createdAt: 30,
        agentConfig: { role: 'builder', machineId: 'machine-1' },
      };
      repository.upsert(newTask);
      expect(
        rawRows(
          path,
          "SELECT task_id, role, chatroom_id, task_json FROM task_state_tasks WHERE task_id = 'task-new'"
        )
      ).toEqual([
        {
          task_id: 'task-new',
          role: 'builder',
          chatroom_id: 'room-1',
          task_json: JSON.stringify(newTask),
        },
      ]);
      expect(
        repository.claimTaskLocally({
          chatroomId: 'room-1',
          role: 'planner',
          taskId: 'task-2',
          occurredAt: 610,
        })
      ).toMatchObject({
        kind: 'claimed',
        projection: { taskId: 'task-2', status: 'acknowledged', updatedAt: 610 },
      });
      expect(
        rawRows(path, 'SELECT task_id, revision FROM task_state_sync_outbox ORDER BY rowid')
      ).toEqual([
        { task_id: 'task-1', revision: 100 },
        { task_id: 'task-2', revision: 610 },
      ]);
    } finally {
      repository.close();
    }

    expect(
      rawRows(
        path,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
      ).map((row) => row.name)
    ).toEqual([
      'task_state_attempts',
      'task_state_markers',
      'task_state_meta',
      'task_state_sync_outbox',
      'task_state_tasks',
    ]);
    expect(
      rawRows(path, "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_meta'")
    ).toEqual([]);
    assertDrizzleSchemaParity(path, [
      taskStateSchema.taskStateTasks,
      taskStateSchema.taskStateAttempts,
      taskStateSchema.taskStateMarkers,
      taskStateSchema.taskStateMeta,
      taskStateSchema.taskStateSyncOutbox,
    ]);
  });
});

describe('task-handoff pre-refactor database compatibility', () => {
  it('preserves schema, reads, writes, and Drizzle parity', async () => {
    const path = tempDbPath('task-handoff');
    createLegacyDatabase(path, TASK_HANDOFF_DDL, (db) => {
      const insert = db.prepare(
        'INSERT INTO task_handoffs(chatroom_id, role, task_ids_json, next_task_id, target_role, handed_off_at) VALUES(?, ?, ?, ?, ?, ?)'
      );
      insert.run('room-1', 'builder', '["task-1","task-2"]', 'task-3', 'user', 42);
      insert.run('room-1', 'planner', '["task-4"]', null, 'builder', 41);
    });
    const masterBefore = sqliteMasterSnapshot(path);

    const repository = createTaskHandoffRepository(path);
    try {
      await expect(repository.getLatest('room-1', 'BUILDER')).resolves.toEqual({
        chatroomId: 'room-1',
        role: 'builder',
        taskIds: ['task-1', 'task-2'],
        nextTaskId: 'task-3',
        targetRole: 'user',
        handedOffAt: 42,
      });
      await expect(repository.getLatest('room-1', 'planner')).resolves.toEqual({
        chatroomId: 'room-1',
        role: 'planner',
        taskIds: ['task-4'],
        targetRole: 'builder',
        handedOffAt: 41,
      });

      await repository.record({
        chatroomId: 'room-1',
        role: 'Planner',
        taskIds: ['task-5', 'task-6'],
        targetRole: 'builder',
        handedOffAt: 100,
      });
      await repository.record({
        chatroomId: 'room-2',
        role: 'builder',
        taskIds: ['task-7'],
        nextTaskId: 'task-next',
        targetRole: 'user',
        handedOffAt: 101,
      });
      await repository.delete('room-1', 'planner');
    } finally {
      repository.close();
    }

    expect(sqliteMasterSnapshot(path)).toEqual(masterBefore);
    expect(
      rawRows(
        path,
        'SELECT chatroom_id, role, task_ids_json, next_task_id, target_role, handed_off_at FROM task_handoffs ORDER BY chatroom_id, role'
      )
    ).toEqual([
      {
        chatroom_id: 'room-1',
        role: 'builder',
        task_ids_json: '["task-1","task-2"]',
        next_task_id: 'task-3',
        target_role: 'user',
        handed_off_at: 42,
      },
      {
        chatroom_id: 'room-2',
        role: 'builder',
        task_ids_json: '["task-7"]',
        next_task_id: 'task-next',
        target_role: 'user',
        handed_off_at: 101,
      },
    ]);
    expect(
      rawRows(path, "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_meta'")
    ).toEqual([]);
    assertDrizzleSchemaParity(path, [taskHandoffSchema.taskHandoffs]);
  });
});

describe('log pre-refactor database compatibility', () => {
  it('upgrades version 2 to 3, preserves rows, reads, writes, and matches Drizzle', () => {
    const path = tempDbPath('log');
    createLegacyDatabase(path, LOG_DDL, (db) => {
      db.prepare("INSERT INTO schema_meta(key, value) VALUES('version', '2')").run();
      const insertLog = db.prepare(
        'INSERT INTO log_entries(id, timestamp, level, source, stream, message, metadata_json) VALUES(?, ?, ?, ?, ?, ?, ?)'
      );
      insertLog.run(
        1,
        100,
        'info',
        'daemon.startup',
        null,
        'startup',
        '{"machineId":"m-1","phase":"boot"}'
      );
      insertLog.run(
        2,
        200,
        'warn',
        'harness:opencode',
        'stdout',
        'room-a prime',
        '{"chatroomId":"room-a","role":"prime","harness":"opencode"}'
      );
      insertLog.run(
        3,
        300,
        'error',
        'harness:claude-sdk',
        'stderr',
        'room-b builder',
        '{"chatroomId":"room-b","role":"builder","harness":"claude-sdk"}'
      );
      insertLog.run(4, 250, 'info', 'daemon.misc', null, 'no metadata', null);

      const insertEvent = db.prepare(
        'INSERT INTO event_stream_entries(id, timestamp, type, payload_json) VALUES(?, ?, ?, ?)'
      );
      insertEvent.run(
        1,
        400,
        'agent.exited',
        '{"type":"agent.exited","timestamp":400,"chatroomId":"room-a","role":"prime"}'
      );
      insertEvent.run(
        2,
        500,
        'agent.exited',
        '{"type":"agent.exited","timestamp":500,"chatroomId":"room-a","role":"prime"}'
      );
      insertEvent.run(
        3,
        600,
        'agent.exited',
        '{"type":"agent.exited","timestamp":600,"chatroomId":"room-b","role":"builder"}'
      );
    });
    const masterBefore = sqliteMasterSnapshot(path);

    const database = openLogDatabase(path);
    const repository = createLogRepository(database);
    try {
      expect(repository.queryAfterId(0, 100)).toEqual([
        {
          id: 1,
          timestamp: 100,
          level: 'info',
          source: 'daemon.startup',
          message: 'startup',
          metadata: { machineId: 'm-1', phase: 'boot' },
        },
        {
          id: 2,
          timestamp: 200,
          level: 'warn',
          source: 'harness:opencode',
          stream: 'stdout',
          message: 'room-a prime',
          metadata: { chatroomId: 'room-a', role: 'prime', harness: 'opencode' },
        },
        {
          id: 3,
          timestamp: 300,
          level: 'error',
          source: 'harness:claude-sdk',
          stream: 'stderr',
          message: 'room-b builder',
          metadata: { chatroomId: 'room-b', role: 'builder', harness: 'claude-sdk' },
        },
        {
          id: 4,
          timestamp: 250,
          level: 'info',
          source: 'daemon.misc',
          message: 'no metadata',
        },
      ]);
      expect(repository.queryAfterId(1, 100).map((row) => row.id)).toEqual([2, 3, 4]);
      expect(repository.queryHistory(undefined, 100).map((row) => row.id)).toEqual([1, 2, 3, 4]);
      expect(
        repository.queryHistory(3, 100, undefined, 'room-a', 'prime').map((row) => row.id)
      ).toEqual([2]);
      expect(
        repository
          .queryHistory(undefined, 100, undefined, undefined, undefined, 'opencode')
          .map((row) => row.id)
      ).toEqual([2]);
      expect(
        repository
          .queryHistory(undefined, 100, undefined, undefined, undefined, undefined, 200, 250)
          .map((row) => row.id)
      ).toEqual([2, 4]);
      expect(repository.queryDaemonHistory().map((row) => row.id)).toEqual([1, 4]);
      expect(
        repository.queryDaemonHistory({ source: 'daemon.startup' }).map((row) => row.id)
      ).toEqual([1]);
      expect(repository.listSources()).toEqual([
        'daemon.misc',
        'daemon.startup',
        'harness:claude-sdk',
        'harness:opencode',
      ]);
      expect(
        repository.listDimensions({ chatroomId: 'room-a', fromTimestamp: 0, toTimestamp: 1000 })
      ).toEqual({ roles: ['prime'], harnesses: ['opencode'] });
      expect(
        repository.listDimensions({ chatroomId: 'room-b', fromTimestamp: 0, toTimestamp: 1000 })
      ).toEqual({ roles: ['builder'], harnesses: ['claude-sdk'] });
      expect(repository.queryEventStream({ chatroomId: 'room-a' })).toEqual([
        {
          id: 1,
          timestamp: 400,
          type: 'agent.exited',
          payload: { type: 'agent.exited', timestamp: 400, chatroomId: 'room-a', role: 'prime' },
        },
        {
          id: 2,
          timestamp: 500,
          type: 'agent.exited',
          payload: { type: 'agent.exited', timestamp: 500, chatroomId: 'room-a', role: 'prime' },
        },
      ]);
      expect(repository.queryEventStream({ chatroomId: 'room-a', afterId: 1 })).toHaveLength(1);

      repository.appendBatch([
        {
          timestamp: 700,
          level: 'info',
          source: 'harness:opencode',
          message: 'new row',
          metadata: { chatroomId: 'room-a', role: 'prime', harness: 'opencode' },
        },
        { timestamp: 701, level: 'debug', source: 'daemon.misc', message: 'plain' },
      ]);
      const newEvent = {
        type: 'agent.restarted',
        timestamp: 800,
        chatroomId: 'room-a',
        role: 'prime',
      };
      expect(repository.writeChatroomEvent(newEvent)).toEqual({
        id: 4,
        timestamp: 800,
        type: 'agent.restarted',
        payload: newEvent,
      });
    } finally {
      database.close();
    }

    expect(sqliteMasterSnapshot(path)).toEqual(masterBefore);
    expect(schemaMetaRows(path)).toEqual([{ key: 'version', value: '3' }]);
    expect(
      rawRows(
        path,
        'SELECT id, timestamp, level, source, stream, message, metadata_json FROM log_entries WHERE id >= 5 ORDER BY id'
      )
    ).toEqual([
      {
        id: 5,
        timestamp: 700,
        level: 'info',
        source: 'harness:opencode',
        stream: null,
        message: 'new row',
        metadata_json: '{"chatroomId":"room-a","role":"prime","harness":"opencode"}',
      },
      {
        id: 6,
        timestamp: 701,
        level: 'debug',
        source: 'daemon.misc',
        stream: null,
        message: 'plain',
        metadata_json: null,
      },
    ]);
    expect(
      rawRows(
        path,
        'SELECT id, timestamp, type, payload_json FROM event_stream_entries WHERE id = 4'
      )
    ).toEqual([
      {
        id: 4,
        timestamp: 800,
        type: 'agent.restarted',
        payload_json:
          '{"type":"agent.restarted","timestamp":800,"chatroomId":"room-a","role":"prime"}',
      },
    ]);
    assertDrizzleSchemaParity(path, [
      schemaMeta,
      logSchema.logEntries,
      logSchema.eventStreamEntries,
    ]);
  });
});
