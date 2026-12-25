import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test, vi } from 'vitest';

import { createScopedActionQueueStore } from './inbox-state-scoped-action-queue-store.js';
import { createInboxStateStore } from '../../infrastructure/repository/inbox-state/inbox-state-store.js';

interface TestEntry {
  readonly seq: number;
  readonly kind: string;
  readonly label: string;
}

function tempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'chatroom-scoped-action-queue-'));
  return join(dir, 'inboxes.sqlite');
}

describe('createScopedActionQueueStore', () => {
  test('round-trips accepted sequence and scope queues through inbox SQLite', () => {
    const store = createInboxStateStore(tempDbPath());
    const queue = createScopedActionQueueStore(store);

    expect(queue.loadAcceptedSeq('machine-1')).toBe(0);
    expect(queue.loadScope('chatroom:room-1')).toBeNull();
    expect(queue.listScopeKeys()).toEqual([]);

    queue.saveAcceptedSeq('machine-1', 4);
    queue.saveScope<TestEntry>('chatroom:room-1', {
      version: 1,
      entries: [
        {
          seq: 3,
          entry: { seq: 3, kind: 'test', label: 'third' },
          attempts: 1,
          enqueuedAt: 100,
          lastError: 'retry me',
        },
      ],
      deadLetters: [
        {
          seq: 1,
          entry: { seq: 1, kind: 'test', label: 'dead' },
          attempts: 3,
          failedAt: 50,
          error: 'boom',
        },
      ],
    });

    expect(queue.loadAcceptedSeq('machine-1')).toBe(4);
    expect(queue.listScopeKeys()).toEqual(['chatroom:room-1']);
    expect(queue.loadScope<TestEntry>('chatroom:room-1')).toEqual({
      version: 1,
      entries: [
        {
          seq: 3,
          entry: { seq: 3, kind: 'test', label: 'third' },
          attempts: 1,
          enqueuedAt: 100,
          lastError: 'retry me',
        },
      ],
      deadLetters: [
        {
          seq: 1,
          entry: { seq: 1, kind: 'test', label: 'dead' },
          attempts: 3,
          failedAt: 50,
          error: 'boom',
        },
      ],
    });
    store.close();
  });

  test('ignores malformed persisted queue state and accepted cursor', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const store = createInboxStateStore(tempDbPath());
    const queue = createScopedActionQueueStore(store);
    store.save(
      { inboxType: 'machine-action-queue', scopeKey: 'chatroom:broken' },
      { version: 99, entries: 'not-an-array' }
    );
    store.save(
      { inboxType: 'machine-action-accepted', scopeKey: 'machine-1' },
      { lastAcceptedSeq: -1 }
    );

    try {
      expect(queue.loadScope('chatroom:broken')).toBeNull();
      expect(queue.loadAcceptedSeq('machine-1')).toBe(0);
      expect(warnSpy).toHaveBeenCalledTimes(2);
    } finally {
      warnSpy.mockRestore();
      store.close();
    }
  });
});
