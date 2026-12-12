import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ConvexError } from 'convex/values';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MachineSyncRetryable } from './failure.js';
import {
  enqueueDelete,
  listOutboxEntries,
  readOutboxEntry,
  recordFailure,
} from './outbox-store.js';
import { outboxDir, outboxPath } from '../paths.js';
import type { MachineSyncClient } from './sync-client.js';
import { createFleetSync, SHUTDOWN_FLUSH_MS, SYNC_MAX_BACKOFF_MS } from './sync-service.js';

const URL = 'http://127.0.0.1:3210';
const OTHER_URL = 'http://127.0.0.1:3211';

/** Write one outbox file directly, so a test can seed a value the store rejects on write. */
async function writeEntryForTest(home: string, entry: object): Promise<void> {
  await mkdir(outboxDir(home, URL), { recursive: true });
  await writeFile(outboxPath('abc', home, URL), JSON.stringify(entry));
}

class FakeClient implements MachineSyncClient {
  readonly deletes: string[] = [];
  deleteFailure: unknown = null;
  deleteOutcome: 'deleted' | 'already_deleted' = 'deleted';
  session = true;
  hang = false;
  /** Runs inside a slow delete, so a test can re-queue the entry mid-flight. */
  duringDelete: (() => Promise<void>) | null = null;

  async hasSession(): Promise<boolean> {
    return this.session;
  }

  async deleteEphemeralMachine(
    machineId: string
  ): Promise<{ status: 'deleted' | 'already_deleted' }> {
    this.deletes.push(machineId);
    if (this.duringDelete !== null) await this.duringDelete();
    if (this.hang) return await new Promise<never>(() => undefined);
    if (this.deleteFailure !== null) throw this.deleteFailure;
    return { status: this.deleteOutcome };
  }
}

function createClock(start = 1_000) {
  let time = start;
  return {
    now: (): number => time,
    sleep: async (ms: number): Promise<void> => {
      time += ms;
    },
    advance: (ms: number): void => {
      time += ms;
    },
    at: (): number => time,
  };
}

describe('fleet backend-delete service', () => {
  let home: string;
  let warnings: string[];

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'fleet-sync-'));
    warnings = [];
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
    vi.useRealTimers();
  });

  function service(client: MachineSyncClient, clock = createClock()) {
    return createFleetSync({
      homeDir: home,
      client,
      convexUrl: URL,
      now: clock.now,
      sleep: clock.sleep,
      warn: (message) => warnings.push(message),
    });
  }

  it('sends one delete and removes the entry on success', async () => {
    const client = new FakeClient();
    await enqueueDelete('abc', URL, home);

    await service(client).flushNow(1_000);

    expect(client.deletes).toEqual(['abc']);
    expect(await listOutboxEntries(home, URL)).toEqual([]);
  });

  it('removes an already-deleted entry', async () => {
    const client = new FakeClient();
    client.deleteOutcome = 'already_deleted';
    await enqueueDelete('abc', URL, home);

    await service(client).flushNow(1_000);

    expect(client.deletes).toEqual(['abc']);
    expect(await listOutboxEntries(home, URL)).toEqual([]);
  });

  it('backs off 1s, 2s and 4s after retryable failures', async () => {
    const client = new FakeClient();
    client.deleteFailure = new Error('fetch failed');
    const clock = createClock();
    const sync = service(client, clock);
    await enqueueDelete('abc', URL, home);

    await sync.flushNow(1_000);
    expect((await readOutboxEntry('abc', home, URL))?.attempts).toBe(1);
    expect((await readOutboxEntry('abc', home, URL))?.nextAttemptAt).toBe(clock.at() + 1_000);

    clock.advance(1_000);
    await sync.flushNow(1_000);
    expect((await readOutboxEntry('abc', home, URL))?.attempts).toBe(2);
    expect((await readOutboxEntry('abc', home, URL))?.nextAttemptAt).toBe(clock.at() + 2_000);

    clock.advance(2_000);
    await sync.flushNow(1_000);
    expect((await readOutboxEntry('abc', home, URL))?.attempts).toBe(3);
    expect((await readOutboxEntry('abc', home, URL))?.nextAttemptAt).toBe(clock.at() + 4_000);
    expect(client.deletes).toHaveLength(3);
  });

  it('caps the backoff at five minutes', async () => {
    const client = new FakeClient();
    client.deleteFailure = new Error('fetch failed');
    const clock = createClock();
    await enqueueDelete('abc', URL, home);
    const entry = await readOutboxEntry('abc', home, URL);
    expect(entry).not.toBeNull();
    if (entry === null) return;

    // Simulate a long-running outage without thousands of iterations.
    await recordFailure({ ...entry, attempts: 20 }, 'fetch failed', clock.at(), home, URL);

    await service(client, clock).flushNow(1_000);
    expect((await readOutboxEntry('abc', home, URL))?.nextAttemptAt).toBe(
      clock.at() + SYNC_MAX_BACKOFF_MS
    );
  });

  it('keeps a no-session entry and does not spin before the next attempt', async () => {
    const client = new FakeClient();
    client.deleteFailure = new MachineSyncRetryable('No stored CLI session for the backend.');
    const clock = createClock();
    const sync = service(client, clock);
    await enqueueDelete('abc', URL, home);

    await sync.flushNow(1_000);
    await sync.flushNow(1_000);

    expect(client.deletes).toHaveLength(1);
    const entry = await readOutboxEntry('abc', home, URL);
    expect(entry?.attempts).toBe(1);
    expect(entry?.nextAttemptAt).toBe(clock.at() + 1_000);
  });

  it('converges after the backend returns', async () => {
    const client = new FakeClient();
    client.deleteFailure = new Error('fetch failed');
    const clock = createClock();
    const sync = service(client, clock);
    await enqueueDelete('abc', URL, home);

    await sync.flushNow(1_000);
    expect((await listOutboxEntries(home, URL)).length).toBe(1);

    client.deleteFailure = null;
    clock.advance(1_000);
    await sync.flushNow(1_000);

    expect(client.deletes).toHaveLength(2);
    expect(await listOutboxEntries(home, URL)).toEqual([]);
  });

  it('treats a missing machine on delete as converged', async () => {
    const client = new FakeClient();
    client.deleteFailure = new ConvexError({ code: 'MACHINE_NOT_FOUND' });
    await enqueueDelete('abc', URL, home);

    await service(client).flushNow(1_000);

    expect(await listOutboxEntries(home, URL)).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it('drops a permanent conflict and warns once', async () => {
    const client = new FakeClient();
    client.deleteFailure = new ConvexError({ code: 'MACHINE_TYPE_CONFLICT' });
    await enqueueDelete('abc', URL, home);

    await service(client).flushNow(1_000);

    expect(await listOutboxEntries(home, URL)).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('MACHINE_TYPE_CONFLICT');
  });

  it('drops an entry that targets another backend', async () => {
    const client = new FakeClient();
    // A hand-edited or migrated outbox file can name a different backend in the
    // same scope directory. The drain must drop it, not deliver it.
    await writeEntryForTest(home, {
      version: 2,
      machineId: 'abc',
      convexUrl: OTHER_URL,
      kind: 'delete',
      attempts: 0,
      nextAttemptAt: 0,
      updatedAt: 1,
    });

    await service(client).flushNow(1_000);

    expect(client.deletes).toEqual([]);
    expect(await listOutboxEntries(home, URL)).toEqual([]);
    expect(warnings[0]).toContain('different backend');
  });

  it('keeps a delete that is re-queued while it is in flight', async () => {
    const client = new FakeClient();
    const clock = createClock();
    const sync = service(client, clock);
    await enqueueDelete('abc', URL, home);
    client.duringDelete = async () => {
      await enqueueDelete('abc', URL, home);
    };

    await sync.flushNow(1_000);

    expect(await readOutboxEntry('abc', home, URL)).not.toBeNull();

    client.duringDelete = null;
    clock.advance(1_000);
    await sync.flushNow(1_000);

    expect(client.deletes).toEqual(['abc', 'abc']);
    expect(await listOutboxEntries(home, URL)).toEqual([]);
  });

  it('reports the delete as skipped, pending or deleted', async () => {
    const client = new FakeClient();
    const clock = createClock();
    const sync = service(client, clock);
    await enqueueDelete('abc', URL, home);

    client.session = false;
    expect(await sync.flushDelete('abc', 1_000)).toEqual({
      status: 'skipped',
      reason: 'no stored CLI session for the backend',
    });
    expect(client.deletes).toEqual([]);

    client.session = true;
    client.deleteFailure = new Error('fetch failed');
    expect(await sync.flushDelete('abc', 1_000)).toEqual({ status: 'pending' });
    expect(await readOutboxEntry('abc', home, URL)).toMatchObject({ kind: 'delete', attempts: 1 });

    client.deleteFailure = null;
    clock.advance(1_000);
    expect(await sync.flushDelete('abc', 1_000)).toEqual({ status: 'deleted' });
    expect(await listOutboxEntries(home, URL)).toEqual([]);
  });

  it('stops inside the shutdown deadline even when a backend call hangs', async () => {
    await enqueueDelete('abc', URL, home);
    const client = new FakeClient();
    client.hang = true;
    const clock = createClock();
    const sync = service(client, clock);
    sync.start();

    const before = clock.at();
    await sync.stop();
    expect(clock.at() - before).toBeLessThanOrEqual(SHUTDOWN_FLUSH_MS);
  });
});
