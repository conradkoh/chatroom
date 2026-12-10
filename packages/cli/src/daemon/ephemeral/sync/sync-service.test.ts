import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ConvexError } from 'convex/values';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MachineSyncRetryable } from './failure.js';
import { outboxDir, outboxPath } from '../paths.js';
import type { OutboxPayload } from './outbox-entry-schema.js';
import {
  enqueueDelete,
  enqueueUpsert,
  listOutboxEntries,
  readOutboxEntry,
  recordFailure,
} from './outbox-store.js';
import type { MachineSyncClient } from './sync-client.js';
import { createFleetSync, SHUTDOWN_FLUSH_MS, SYNC_MAX_BACKOFF_MS } from './sync-service.js';
import type { RecordedState } from '../state/state-store.js';
import { updateFleetState } from '../state/state-store.js';

const URL = 'http://127.0.0.1:3210';
const OTHER_URL = 'http://127.0.0.1:3211';
const IMAGE = 'chatroom-ephemeral:1.0.0';

function payload(): OutboxPayload {
  return {
    hostname: 'host-a',
    os: 'darwin',
    fleetState: 'running',
    fleetImage: IMAGE,
    fleetCreatedAt: 1_765_350_000_000,
  };
}

class FakeClient implements MachineSyncClient {
  readonly writes: ({ machineId: string } & OutboxPayload)[] = [];
  readonly deletes: string[] = [];
  writeFailure: unknown = null;
  deleteFailure: unknown = null;
  writeOutcome: 'written' | 'skipped' = 'written';
  deleteOutcome: 'deleted' | 'already_deleted' = 'deleted';
  session = true;
  hang = false;
  /** Runs inside a slow write, so a test can enqueue a newer entry mid-flight. */
  duringWrite: (() => Promise<void>) | null = null;

  async hasSession(): Promise<boolean> {
    return this.session;
  }

  async writeEphemeralMachine(
    input: { machineId: string } & OutboxPayload
  ): Promise<{ status: 'written' | 'skipped' }> {
    this.writes.push(input);
    if (this.duringWrite !== null) await this.duringWrite();
    if (this.hang) return await new Promise<never>(() => undefined);
    if (this.writeFailure !== null) throw this.writeFailure;
    return { status: this.writeOutcome };
  }

  async deleteEphemeralMachine(
    machineId: string
  ): Promise<{ status: 'deleted' | 'already_deleted' }> {
    this.deletes.push(machineId);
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

describe('fleet mirror sync service', () => {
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
      hostname: 'host-a',
      os: 'darwin',
      now: clock.now,
      sleep: clock.sleep,
      warn: (message) => warnings.push(message),
    });
  }

  async function seedRecords(states: Record<string, RecordedState>): Promise<void> {
    await updateFleetState((state) => {
      for (const [id, recordedState] of Object.entries(states)) {
        state.machines[id] = {
          id,
          type: 'docker',
          image: IMAGE,
          createdAt: '2026-01-02T03:04:05.000Z',
          recordedState,
          recordedAt: '2026-01-02T03:04:06.000Z',
          credentialId: `credential-${id}`,
        };
      }
      return state;
    }, home);
  }

  it('sends one upsert and removes the entry on success', async () => {
    const client = new FakeClient();
    await enqueueUpsert('abc', payload(), URL, home);

    await service(client).flushNow(1_000);

    expect(client.writes).toHaveLength(1);
    expect(client.writes[0]?.machineId).toBe('abc');
    expect(await listOutboxEntries(home)).toEqual([]);
  });

  it('removes a skipped upsert and an already-deleted delete', async () => {
    const client = new FakeClient();
    client.writeOutcome = 'skipped';
    client.deleteOutcome = 'already_deleted';
    await enqueueUpsert('abc', payload(), URL, home);
    await enqueueDelete('def', URL, home);

    await service(client).flushNow(1_000);

    expect(client.writes).toHaveLength(1);
    expect(client.deletes).toEqual(['def']);
    expect(await listOutboxEntries(home)).toEqual([]);
  });

  it('backs off 1s, 2s and 4s after retryable failures', async () => {
    const client = new FakeClient();
    client.writeFailure = new Error('fetch failed');
    const clock = createClock();
    const sync = service(client, clock);
    await enqueueUpsert('abc', payload(), URL, home);

    await sync.flushNow(1_000);
    expect((await readOutboxEntry('abc', home))?.attempts).toBe(1);
    expect((await readOutboxEntry('abc', home))?.nextAttemptAt).toBe(clock.at() + 1_000);

    clock.advance(1_000);
    await sync.flushNow(1_000);
    expect((await readOutboxEntry('abc', home))?.attempts).toBe(2);
    expect((await readOutboxEntry('abc', home))?.nextAttemptAt).toBe(clock.at() + 2_000);

    clock.advance(2_000);
    await sync.flushNow(1_000);
    expect((await readOutboxEntry('abc', home))?.attempts).toBe(3);
    expect((await readOutboxEntry('abc', home))?.nextAttemptAt).toBe(clock.at() + 4_000);
    expect(client.writes).toHaveLength(3);
  });

  it('caps the backoff at five minutes', async () => {
    const client = new FakeClient();
    client.writeFailure = new Error('fetch failed');
    const clock = createClock();
    await enqueueUpsert('abc', payload(), URL, home);
    const entry = await readOutboxEntry('abc', home);
    expect(entry).not.toBeNull();
    if (entry === null) return;

    // Simulate a long-running outage without thousands of iterations.
    await recordFailure({ ...entry, attempts: 20 }, 'fetch failed', clock.at(), home);

    await service(client, clock).flushNow(1_000);
    expect((await readOutboxEntry('abc', home))?.nextAttemptAt).toBe(
      clock.at() + SYNC_MAX_BACKOFF_MS
    );
  });

  it('keeps a no-session entry and does not spin before the next attempt', async () => {
    const client = new FakeClient();
    client.writeFailure = new MachineSyncRetryable('No stored CLI session for the backend.');
    const clock = createClock();
    const sync = service(client, clock);
    await enqueueUpsert('abc', payload(), URL, home);

    await sync.flushNow(1_000);
    await sync.flushNow(1_000);

    expect(client.writes).toHaveLength(1);
    const entry = await readOutboxEntry('abc', home);
    expect(entry?.attempts).toBe(1);
    expect(entry?.nextAttemptAt).toBe(clock.at() + 1_000);
  });

  it('converges after the backend returns', async () => {
    const client = new FakeClient();
    client.writeFailure = new Error('fetch failed');
    const clock = createClock();
    const sync = service(client, clock);
    await enqueueUpsert('abc', payload(), URL, home);

    await sync.flushNow(1_000);
    expect((await listOutboxEntries(home)).length).toBe(1);

    client.writeFailure = null;
    clock.advance(1_000);
    await sync.flushNow(1_000);

    expect(client.writes).toHaveLength(2);
    expect(await listOutboxEntries(home)).toEqual([]);
  });

  it('treats a missing machine on delete as converged', async () => {
    const client = new FakeClient();
    client.deleteFailure = new ConvexError({ code: 'MACHINE_NOT_FOUND' });
    await enqueueDelete('abc', URL, home);

    await service(client).flushNow(1_000);

    expect(await listOutboxEntries(home)).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it('drops a permanent conflict and warns once', async () => {
    const client = new FakeClient();
    client.writeFailure = new ConvexError({ code: 'MACHINE_TYPE_CONFLICT' });
    await enqueueUpsert('abc', payload(), URL, home);

    await service(client).flushNow(1_000);

    expect(await listOutboxEntries(home)).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('MACHINE_TYPE_CONFLICT');
  });

  it('drops an entry that targets another backend', async () => {
    const client = new FakeClient();
    await enqueueUpsert('abc', payload(), OTHER_URL, home);

    await service(client).flushNow(1_000);

    expect(client.writes).toEqual([]);
    expect(await listOutboxEntries(home)).toEqual([]);
    expect(warnings[0]).toContain('different backend');
  });

  it('sends only the delete when a create and a delete race before a flush', async () => {
    const client = new FakeClient();
    await enqueueUpsert('abc', payload(), URL, home);
    await enqueueDelete('abc', URL, home);

    await service(client).flushNow(1_000);

    expect(client.writes).toEqual([]);
    expect(client.deletes).toEqual(['abc']);
  });

  it('keeps a delete that arrives while an upsert is in flight', async () => {
    const client = new FakeClient();
    const clock = createClock();
    const sync = service(client, clock);
    await enqueueUpsert('abc', payload(), URL, home);
    client.duringWrite = async () => {
      await enqueueDelete('abc', URL, home);
    };

    await sync.flushNow(1_000);

    // The upsert succeeded, but its removal must not erase the newer delete.
    expect((await readOutboxEntry('abc', home))?.kind).toBe('delete');

    client.duringWrite = null;
    clock.advance(1_000);
    await sync.flushNow(1_000);

    expect(client.deletes).toEqual(['abc']);
    expect(await listOutboxEntries(home)).toEqual([]);
  });

  it('keeps the retry backoff when the heartbeat re-queues a failing upsert', async () => {
    await seedRecords({ a: 'running' });
    const client = new FakeClient();
    client.writeFailure = new Error('fetch failed');
    const clock = createClock();
    const sync = service(client, clock);

    await enqueueUpsert('a', payload(), URL, home);
    await sync.flushNow(1_000);
    const failed = await readOutboxEntry('a', home);
    expect(failed?.attempts).toBe(1);
    expect(failed?.nextAttemptAt).toBe(clock.at() + 1_000);
    if (failed === null) return;

    // Age only the write time so the next heartbeat is observable.
    await writeFile(outboxPath('a', home), `${JSON.stringify({ ...failed, updatedAt: 1 })}\n`);

    sync.start();
    await vi.waitFor(async () => {
      expect((await readOutboxEntry('a', home))?.updatedAt).toBeGreaterThan(1);
    });
    const requeued = await readOutboxEntry('a', home);
    expect(requeued?.attempts).toBe(1);
    expect(requeued?.nextAttemptAt).toBe(failed.nextAttemptAt);
    await sync.stop();
  });

  it('reports the delete mirror as skipped, pending or deleted', async () => {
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
    expect(await readOutboxEntry('abc', home)).toMatchObject({ kind: 'delete', attempts: 1 });

    client.deleteFailure = null;
    clock.advance(1_000);
    expect(await sync.flushDelete('abc', 1_000)).toEqual({ status: 'deleted' });
    expect(await listOutboxEntries(home)).toEqual([]);
  });

  it('enqueues one upsert per record on the heartbeat', async () => {
    await seedRecords({ a: 'running', b: 'orphaned' });
    const client = new FakeClient();
    const sync = service(client);
    sync.start();

    await vi.waitFor(() => {
      expect(client.writes).toHaveLength(2);
    });

    const byId = new Map(client.writes.map((write) => [write.machineId, write]));
    expect(byId.get('a')?.fleetState).toBe('running');
    expect(byId.get('b')?.fleetState).toBe('stopped');
    await sync.stop();
  });

  it('repairs a corrupt outbox file from the heartbeat', async () => {
    await seedRecords({ a: 'running' });
    await mkdir(outboxDir(home), { recursive: true });
    await writeFile(outboxPath('a', home), '{not json');
    const client = new FakeClient();
    const sync = service(client);
    sync.start();

    await vi.waitFor(() => {
      expect(client.writes).toHaveLength(1);
    });
    expect(client.writes[0]?.machineId).toBe('a');
    expect(client.writes[0]?.fleetState).toBe('running');
    await sync.stop();
  });

  it('stops inside the shutdown deadline even when a backend call hangs', async () => {
    await enqueueUpsert('abc', payload(), URL, home);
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
