import { DatabaseSync } from 'node:sqlite';

import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { assertDrizzleSqliteSupport, createDrizzleClient } from './drizzle-client.js';

describe('drizzle client', () => {
  it('reports the Node.js floor when setReturnArrays is missing', () => {
    expect(() => assertDrizzleSqliteSupport({})).toThrow(
      `chatroom requires Node.js 22.16.0 or newer for SQLite (running ${process.versions.node})`
    );
  });

  it('runs a Drizzle select against a real in-memory database', () => {
    const client = new DatabaseSync(':memory:');
    try {
      const db = createDrizzleClient(client);
      const rows = db.all<{ value: number }>(sql`SELECT 1 AS value`);
      expect(rows).toEqual([{ value: 1 }]);
    } finally {
      client.close();
    }
  });
});
