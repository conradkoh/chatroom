import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { describe, expect, it } from 'vitest';

import { openLogDatabase } from './open-log-database.js';

const CHATROOM_INDEXES = [
  'idx_log_entries_chatroom_timestamp_id',
  'idx_log_entries_chatroom_role_timestamp_id',
  'idx_log_entries_chatroom_harness_timestamp_id',
  'idx_log_entries_chatroom_source_timestamp_id',
];

function indexNames(db: DatabaseSync): string[] {
  return (db.prepare('PRAGMA index_list(log_entries)').all() as { name: string }[]).map(
    (row) => row.name
  );
}

describe('openLogDatabase', () => {
  it('enables WAL and supports two connections', () => {
    const path = join(tmpdir(), `logs-${randomUUID()}.sqlite`);
    const a = openLogDatabase(path);
    const b = openLogDatabase(path);
    expect(a.client.prepare('PRAGMA journal_mode').get()).toMatchObject({
      journal_mode: 'wal',
    });
    a.client.exec(
      "INSERT INTO log_entries(timestamp,level,source,message) VALUES(1,'info','x','hello')"
    );
    expect(b.client.prepare('SELECT message FROM log_entries').get()).toMatchObject({
      message: 'hello',
    });
    a.close();
    b.close();
  });

  it('creates the chatroom metadata filter indexes and records schema version 3', () => {
    const path = join(tmpdir(), `logs-${randomUUID()}.sqlite`);
    const connection = openLogDatabase(path);
    expect(indexNames(connection.client)).toEqual(expect.arrayContaining(CHATROOM_INDEXES));
    expect(
      connection.client.prepare("SELECT value FROM schema_meta WHERE key='version'").get()
    ).toMatchObject({ value: '3' });
    connection.close();
  });

  it('adds the chatroom metadata filter indexes to an existing version 2 database', () => {
    const path = join(tmpdir(), `logs-${randomUUID()}.sqlite`);
    const legacy = new DatabaseSync(path);
    legacy.exec('CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    legacy.exec(`CREATE TABLE log_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp INTEGER NOT NULL,
      level TEXT NOT NULL,
      source TEXT NOT NULL,
      stream TEXT,
      message TEXT NOT NULL,
      metadata_json TEXT
    )`);
    legacy.exec('CREATE INDEX idx_log_entries_source_id ON log_entries(source, id)');
    legacy.prepare("INSERT INTO schema_meta(key,value) VALUES('version','2')").run();
    legacy
      .prepare(
        `INSERT INTO log_entries(timestamp,level,source,message,metadata_json)
         VALUES(1,'info','harness:opencode','old','{"chatroomId":"room-a"}')`
      )
      .run();
    legacy.close();

    const connection = openLogDatabase(path);
    expect(indexNames(connection.client)).toEqual(expect.arrayContaining(CHATROOM_INDEXES));
    expect(connection.client.prepare('SELECT message FROM log_entries').get()).toMatchObject({
      message: 'old',
    });
    connection.close();
  });
});
