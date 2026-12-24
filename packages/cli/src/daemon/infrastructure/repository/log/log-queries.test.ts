import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

import { describe, expect, it } from 'vitest';

import {
  buildAfterIdQuery,
  buildDimensionQueries,
  buildHistoryQuery,
} from './log-queries.js';
import { openLogDatabase } from './open-log-database.js';

function plan(
  client: DatabaseSync,
  query: { toSQL(): { sql: string; params: unknown[] } }
): string {
  const compiled = query.toSQL();
  return (
    client
      .prepare(`EXPLAIN QUERY PLAN ${compiled.sql}`)
      .all(...(compiled.params as never[])) as { detail: string }[]
  )
    .map((row) => row.detail)
    .join('\n');
}

describe('log queries', () => {
  it('reads chatroom history and after-id pages through the chatroom timestamp index', () => {
    const database = openLogDatabase(join(tmpdir(), `logs-${randomUUID()}.sqlite`));
    try {
      const now = Date.now();
      const history = buildHistoryQuery(database.db, {
        scope: { kind: 'chatroom', chatroomId: 'room-a' },
        role: 'prime',
        fromTimestamp: now - 3_600_000,
        toTimestamp: now,
        limit: 500,
      });
      expect(plan(database.client, history)).toContain('idx_log_entries_chatroom_timestamp_id');

      const afterId = buildAfterIdQuery(database.db, {
        scope: { kind: 'chatroom', chatroomId: 'room-a' },
        fromTimestamp: now - 3_600_000,
        toTimestamp: now,
        limit: 500,
      });
      expect(plan(database.client, afterId)).toContain('idx_log_entries_chatroom_timestamp_id');
    } finally {
      database.close();
    }
  });

  it('reads dimension values through each chatroom expression index', () => {
    const database = openLogDatabase(join(tmpdir(), `logs-${randomUUID()}.sqlite`));
    try {
      const now = Date.now();
      const dimensions = buildDimensionQueries(
        database.db,
        'room-a',
        { fromTimestamp: now - 3_600_000, toTimestamp: now },
        100
      );
      expect(plan(database.client, dimensions.roles)).toContain(
        'idx_log_entries_chatroom_role_timestamp_id'
      );
      expect(plan(database.client, dimensions.harnesses)).toContain(
        'idx_log_entries_chatroom_harness_timestamp_id'
      );
      expect(plan(database.client, dimensions.sources)).toContain(
        'idx_log_entries_chatroom_source_timestamp_id'
      );
    } finally {
      database.close();
    }
  });

  it('binds the window bounds and clamps the dimension limit', () => {
    const database = openLogDatabase(join(tmpdir(), `logs-${randomUUID()}.sqlite`));
    try {
      const dimensions = buildDimensionQueries(
        database.db,
        'room-a',
        { fromTimestamp: 100, toTimestamp: 200 },
        5000
      );
      for (const query of [dimensions.roles, dimensions.harnesses]) {
        const compiled = query.toSQL();
        expect(compiled.sql).toContain('>= ?');
        expect(compiled.sql).toContain('<= ?');
        expect(compiled.params).toEqual(['room-a', 100, 200, 1000]);
      }
      const sources = dimensions.sources.toSQL();
      expect(sources.sql).toContain('>= ?');
      expect(sources.sql).toContain('<= ?');
      expect(sources.params).toEqual(['room-a', 100, 200, 'harness:%', 1000]);
    } finally {
      database.close();
    }
  });

  it('binds the metadata filters in clause order and clamps the limit', () => {
    const database = openLogDatabase(join(tmpdir(), `logs-${randomUUID()}.sqlite`));
    try {
      const query = buildHistoryQuery(database.db, {
        beforeId: 42,
        source: 'harness:opencode',
        scope: { kind: 'chatroom', chatroomId: 'room-a' },
        role: 'prime',
        harness: 'opencode',
        fromTimestamp: 100,
        toTimestamp: 200,
        limit: 5000,
      });
      expect(query.toSQL().params).toEqual([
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
    } finally {
      database.close();
    }
  });

  it('filters daemon-scoped history to entries with no chatroomId metadata', () => {
    const database = openLogDatabase(join(tmpdir(), `logs-${randomUUID()}.sqlite`));
    try {
      const query = buildHistoryQuery(database.db, {
        source: 'daemon.startup',
        scope: { kind: 'daemon' },
        fromTimestamp: 100,
        toTimestamp: 200,
        limit: 500,
      });
      expect(query.toSQL().params).toEqual(['daemon.startup', 100, 200, 500]);
    } finally {
      database.close();
    }
  });
});
