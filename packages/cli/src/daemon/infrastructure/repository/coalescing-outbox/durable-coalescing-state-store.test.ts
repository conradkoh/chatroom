import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { describe, expect, it } from 'vitest';

import { openDurableCoalescingStateStore } from './durable-coalescing-state-store.js';

describe('durable coalescing state store', () => {
  it('supersedes payloads with one row per delivery key', () => {
    const store = openDurableCoalescingStateStore(
      join(mkdtempSync(join(tmpdir(), 'coalesce-')), 'cp.sqlite')
    );
    store.upsertPending('wd', JSON.stringify({ revision: 1 }));
    store.upsertPending('wd', JSON.stringify({ revision: 2 }));
    expect(store.getPending('wd')?.payloadJson).toBe(JSON.stringify({ revision: 2 }));
    store.markDone('wd');
    expect(store.getPending('wd')).toBeNull();
    store.close();
  });
  it('recovers pending keys after reopen', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'coalesce-')), 'cp.sqlite');
    let store = openDurableCoalescingStateStore(path);
    store.upsertPending('wd', '{}');
    store.close();
    store = openDurableCoalescingStateStore(path);
    expect(store.listPendingKeys()).toContain('wd');
    store.close();
  });
  it('resets in-flight rows to pending on reopen', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'coalesce-')), 'cp.sqlite');
    let store = openDurableCoalescingStateStore(path);
    store.upsertPending('wd', '{}');
    store.close();

    const seeded = new DatabaseSync(path);
    seeded
      .prepare(
        "UPDATE coalescing_outbox_entries SET status = 'in_flight' WHERE delivery_key = 'wd'"
      )
      .run();
    seeded.close();

    store = openDurableCoalescingStateStore(path);
    try {
      const check = new DatabaseSync(path);
      try {
        expect(
          check
            .prepare("SELECT status FROM coalescing_outbox_entries WHERE delivery_key = 'wd'")
            .get()
        ).toEqual({ status: 'pending' });
      } finally {
        check.close();
      }
    } finally {
      store.close();
    }
  });
});
