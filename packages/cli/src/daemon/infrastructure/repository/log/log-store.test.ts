import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createLogRepository } from './log-repository.js';
import { openLogDatabase } from './open-log-database.js';

function tempLogDatabasePath(): string {
  return join(tmpdir(), `logs-${randomUUID()}.sqlite`);
}

describe('log store', () => {
  it('uses row ids for same-millisecond entries and clamps limits', () => {
    const database = openLogDatabase(tempLogDatabasePath());
    const repository = createLogRepository(database);
    try {
      repository.appendBatch([
        { timestamp: 1, level: 'info', source: 'harness:x', message: 'a' },
        { timestamp: 1, level: 'info', source: 'harness:x', message: 'b' },
      ]);
      const rows = repository.queryAfterId(0, 0);
      expect(rows.map((x) => x.message)).toEqual(['a']);
      expect(repository.queryAfterId(rows[0]!.id, 100).map((x) => x.message)).toEqual(['b']);
      expect(repository.queryHistory(undefined, 2000)).toHaveLength(2);
    } finally {
      database.close();
    }
  });

  it('filters history by timestamp bounds', () => {
    const database = openLogDatabase(tempLogDatabasePath());
    const repository = createLogRepository(database);
    try {
      repository.appendBatch([
        { timestamp: 100, level: 'info', source: 'test', message: 'before' },
        { timestamp: 200, level: 'info', source: 'test', message: 'inside' },
        { timestamp: 300, level: 'info', source: 'test', message: 'after' },
      ]);
      expect(
        repository
          .queryHistory(undefined, 100, undefined, undefined, undefined, undefined, 150, 250)
          .map((x) => x.message)
      ).toEqual(['inside']);
    } finally {
      database.close();
    }
  });

  it('filters by metadata dimensions and lists distinct dimensions', () => {
    const database = openLogDatabase(tempLogDatabasePath());
    const repository = createLogRepository(database);
    try {
      repository.appendBatch([
        {
          timestamp: 1,
          level: 'info',
          source: 'harness:claude-sdk',
          message: 'one',
          metadata: { chatroomId: 'room-a', role: 'builder', harness: 'claude-sdk' },
        },
        {
          timestamp: 2,
          level: 'info',
          source: 'harness:codex',
          message: 'two',
          metadata: { chatroomId: 'room-b', role: 'planner', harness: 'codex' },
        },
        { timestamp: 3, level: 'info', source: 'harness:legacy', message: 'three' },
      ]);
      expect(
        repository
          .queryHistory(undefined, 100, undefined, 'room-a', 'builder')
          .map((x) => x.message)
      ).toEqual(['one']);
      expect(
        repository
          .queryHistory(undefined, 100, undefined, undefined, undefined, 'legacy')
          .map((x) => x.message)
      ).toEqual(['three']);
      expect(
        repository.listDimensions({ chatroomId: 'room-a', fromTimestamp: 0, toTimestamp: 10 })
      ).toEqual({
        roles: ['builder'],
        harnesses: ['claude-sdk'],
      });
      expect(
        repository.listDimensions({ chatroomId: 'room-b', fromTimestamp: 0, toTimestamp: 10 })
      ).toEqual({
        roles: ['planner'],
        harnesses: ['codex'],
      });
    } finally {
      database.close();
    }
  });

  it('lists only roles and harnesses inside the window and the chatroom', () => {
    const database = openLogDatabase(tempLogDatabasePath());
    const repository = createLogRepository(database);
    try {
      repository.appendBatch([
        {
          timestamp: 100,
          level: 'info',
          source: 'harness:old-harness',
          message: 'old',
          metadata: { chatroomId: 'room-a', role: 'old-role', harness: 'old-harness' },
        },
        {
          timestamp: 1000,
          level: 'info',
          source: 'harness:new-harness',
          message: 'new',
          metadata: { chatroomId: 'room-a', role: 'new-role', harness: 'new-harness' },
        },
        {
          timestamp: 1000,
          level: 'info',
          source: 'harness:source-only',
          message: 'source prefix',
          metadata: { chatroomId: 'room-a', role: 'new-role' },
        },
        {
          timestamp: 1000,
          level: 'info',
          source: 'harness:other-harness',
          message: 'other room',
          metadata: { chatroomId: 'room-b', role: 'other-role', harness: 'other-harness' },
        },
      ]);
      expect(
        repository.listDimensions({
          chatroomId: 'room-a',
          fromTimestamp: 900,
          toTimestamp: 1100,
        })
      ).toEqual({ roles: ['new-role'], harnesses: ['new-harness', 'source-only'] });
    } finally {
      database.close();
    }
  });

  it('selects daemon-scoped rows by named filters and leaves chatroom rows out', () => {
    const database = openLogDatabase(tempLogDatabasePath());
    const repository = createLogRepository(database);
    try {
      repository.appendBatch([
        {
          timestamp: 1,
          level: 'info',
          source: 'daemon.startup',
          message: 'startup',
          metadata: { machineId: 'machine-1', phase: 'lock-cleanup' },
        },
        { timestamp: 2, level: 'info', source: 'daemon.misc', message: 'no metadata' },
        {
          timestamp: 3,
          level: 'info',
          source: 'harness:x',
          message: 'room row',
          metadata: { chatroomId: 'room-a', role: 'builder' },
        },
      ]);

      expect(repository.queryDaemonHistory().map((row) => row.message)).toEqual([
        'startup',
        'no metadata',
      ]);
      expect(
        repository
          .queryDaemonHistory({ source: 'daemon.startup', limit: 1 })
          .map((row) => row.message)
      ).toEqual(['startup']);
      expect(repository.queryDaemonHistory({ beforeId: 2 }).map((row) => row.message)).toEqual([
        'startup',
      ]);
      // A role filter cannot pull a chatroom-scoped row into the daemon view.
      expect(repository.queryDaemonHistory({ role: 'builder' })).toEqual([]);
    } finally {
      database.close();
    }
  });

  it('stores migrated events in the dedicated event stream table', () => {
    const database = openLogDatabase(tempLogDatabasePath());
    const repository = createLogRepository(database);
    try {
      const firstEvent = repository.writeChatroomEvent({
        type: 'agent.exited',
        timestamp: 42,
        chatroomId: 'room-a',
        role: 'builder',
      });
      const secondEvent = repository.writeChatroomEvent({
        type: 'agent.exited',
        timestamp: 43,
        chatroomId: 'room-b',
        role: 'planner',
      });
      expect(firstEvent.id).toBeGreaterThan(0);
      expect(secondEvent.id).toBe(firstEvent.id + 1);

      expect(repository.queryEventStream({ chatroomId: 'room-a' })).toMatchObject([
        {
          timestamp: 42,
          type: 'agent.exited',
          payload: { chatroomId: 'room-a', role: 'builder' },
        },
      ]);
      expect(repository.queryEventStream({ chatroomId: 'room-a' })).toHaveLength(1);
      expect(repository.queryHistory()).toEqual([]);
    } finally {
      database.close();
    }
  });
});
