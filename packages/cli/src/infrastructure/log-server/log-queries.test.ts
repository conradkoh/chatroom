import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

import { describe, expect, it } from 'vitest';

import {
  buildAfterIdQuery,
  buildDimensionQueries,
  buildHistoryQuery,
  type SqlQuery,
} from './log-queries.js';
import { openLogDatabase } from './open-log-database.js';

function plan(db: DatabaseSync, query: SqlQuery): string {
  return (
    db.prepare(`EXPLAIN QUERY PLAN ${query.sql}`).all(...query.params) as { detail: string }[]
  )
    .map((row) => row.detail)
    .join('\n');
}

describe('log queries', () => {
  it('reads chatroom history and dimensions through the chatroom indexes', () => {
    const db = openLogDatabase(join(tmpdir(), `logs-${randomUUID()}.sqlite`));
    const now = Date.now();
    const history = buildHistoryQuery({
      scope: { kind: 'chatroom', chatroomId: 'room-a' },
      role: 'prime',
      fromTimestamp: now - 3_600_000,
      toTimestamp: now,
      limit: 500,
    });
    expect(plan(db, history)).toContain('idx_log_entries_chatroom_timestamp_id');

    const afterId = buildAfterIdQuery({
      scope: { kind: 'chatroom', chatroomId: 'room-a' },
      fromTimestamp: now - 3_600_000,
      toTimestamp: now,
      limit: 500,
    });
    expect(plan(db, afterId)).toContain('idx_log_entries_chatroom_timestamp_id');

    const dimensions = buildDimensionQueries('room-a', 100);
    expect(plan(db, dimensions.roles)).toContain('idx_log_entries_chatroom_role_timestamp_id');
    expect(plan(db, dimensions.harnesses)).toContain(
      'idx_log_entries_chatroom_harness_timestamp_id'
    );
    expect(plan(db, dimensions.sources)).toContain('idx_log_entries_chatroom_source_timestamp_id');
    db.close();
  });

  it('binds the metadata filters in clause order and clamps the limit', () => {
    const query = buildHistoryQuery({
      beforeId: 42,
      source: 'harness:opencode',
      scope: { kind: 'chatroom', chatroomId: 'room-a' },
      role: 'prime',
      harness: 'opencode',
      fromTimestamp: 100,
      toTimestamp: 200,
      limit: 5000,
    });
    expect(query.sql).toBe(
      'SELECT * FROM log_entries WHERE 1=1 AND id < ? AND source = ? ' +
        "AND json_extract(metadata_json, '$.chatroomId') = ? " +
        "AND json_extract(metadata_json, '$.role') = ? " +
        "AND (json_extract(metadata_json, '$.harness') = ? OR source = ?) " +
        'AND timestamp >= ? AND timestamp <= ? ORDER BY id DESC LIMIT ?'
    );
    expect(query.params).toEqual([
      42,
      'harness:opencode',
      'room-a',
      'prime',
      'opencode',
      'harness:opencode',
      100,
      200,
      1000,
    ]);
  });

  it('filters daemon-scoped history to entries with no chatroomId metadata', () => {
    const query = buildHistoryQuery({
      source: 'daemon.startup',
      scope: { kind: 'daemon' },
      fromTimestamp: 100,
      toTimestamp: 200,
      limit: 500,
    });
    expect(query.sql).toBe(
      'SELECT * FROM log_entries WHERE 1=1 AND source = ? ' +
        "AND json_extract(metadata_json, '$.chatroomId') IS NULL " +
        'AND timestamp >= ? AND timestamp <= ? ORDER BY id DESC LIMIT ?'
    );
    expect(query.params).toEqual(['daemon.startup', 100, 200, 500]);
  });
});
