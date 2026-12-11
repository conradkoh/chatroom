import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { SCHEMA_VERSION } from './log-schema.js';
import { openLogDatabase } from './open-log-database.js';

describe('openLogDatabase', () => {
  it('enables WAL and supports two connections', () => {
    const path = join(tmpdir(), `logs-${randomUUID()}.sqlite`);
    const a = openLogDatabase(path);
    const b = openLogDatabase(path);
    expect(a.prepare('PRAGMA journal_mode').get()).toMatchObject({ journal_mode: 'wal' });
    a.exec("INSERT INTO log_entries(timestamp,level,source,message) VALUES(1,'info','x','hello')");
    expect(b.prepare('SELECT message FROM log_entries').get()).toMatchObject({ message: 'hello' });
    a.close();
    b.close();
  });

  it('creates the chatroom metadata filter indexes', () => {
    const path = join(tmpdir(), `logs-${randomUUID()}.sqlite`);
    const db = openLogDatabase(path);
    const names = (db.prepare('PRAGMA index_list(log_entries)').all() as { name: string }[]).map(
      (row) => row.name
    );
    expect(names).toEqual(
      expect.arrayContaining([
        'idx_log_entries_chatroom_timestamp_id',
        'idx_log_entries_chatroom_role_timestamp_id',
        'idx_log_entries_chatroom_harness_timestamp_id',
        'idx_log_entries_chatroom_source_timestamp_id',
      ])
    );
    expect(db.prepare("SELECT value FROM schema_meta WHERE key='version'").get()).toMatchObject({
      value: String(SCHEMA_VERSION),
    });
    db.close();
  });
});
