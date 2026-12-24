import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { openPersistenceDatabase } from './open-database.js';
import { appendOutboundEvent } from './outbound-event-repository.js';
import { listHarnessStreamLines } from './harness-stream-repository.js';

function tempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'v2-read-model-'));
  return join(dir, 'events.sqlite');
}

function harnessStream(
  harness: string,
  line: string,
  timestamp: number
): {
  type: 'harness.stream';
  harness: string;
  stream: 'stdout';
  line: string;
  timestamp: number;
} {
  return { type: 'harness.stream', harness, stream: 'stdout', line, timestamp };
}

describe('listHarnessStreamLines', () => {
  it('returns harness.stream events in chronological order', () => {
    const connection = openPersistenceDatabase(tempDbPath());
    try {
      appendOutboundEvent(connection.db, harnessStream('h1', 'first', 100));
      appendOutboundEvent(connection.db, harnessStream('h1', 'second', 200));
      appendOutboundEvent(connection.db, harnessStream('h2', 'other', 300));

      const lines = listHarnessStreamLines(connection.db);
      expect(lines).toEqual([
        harnessStream('h1', 'first', 100),
        harnessStream('h1', 'second', 200),
        harnessStream('h2', 'other', 300),
      ]);
    } finally {
      connection.close();
    }
  });

  it('filters by harness when provided', () => {
    const connection = openPersistenceDatabase(tempDbPath());
    try {
      appendOutboundEvent(connection.db, harnessStream('h1', 'a', 1));
      appendOutboundEvent(connection.db, harnessStream('h2', 'b', 2));

      expect(listHarnessStreamLines(connection.db, { harness: 'h1' })).toEqual([
        harnessStream('h1', 'a', 1),
      ]);
    } finally {
      connection.close();
    }
  });
});
