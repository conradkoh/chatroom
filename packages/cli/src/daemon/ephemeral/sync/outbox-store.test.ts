import { mkdtemp, readdir, readFile, rm, stat, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { fleetDir, outboxDir, outboxPath } from '../paths.js';
import { outboxEntrySchema } from './outbox-entry-schema.js';
import type { OutboxPayload } from './outbox-entry-schema.js';
import {
  enqueueDelete,
  enqueueUpsert,
  listOutboxEntries,
  readOutboxEntry,
  recordFailure,
  removeOutboxEntryIfKind,
} from './outbox-store.js';

const URL = 'http://127.0.0.1:3210';

function payload(hostname = 'host-a'): OutboxPayload {
  return {
    hostname,
    os: 'darwin',
    fleetState: 'running',
    fleetImage: 'chatroom-ephemeral:1.0.0',
    fleetCreatedAt: 1_765_350_000_000,
  };
}

describe('fleet mirror outbox', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'fleet-outbox-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('keeps one file per machine and the latest upsert payload', async () => {
    await enqueueUpsert('abc', payload('first'), URL, home);
    await enqueueUpsert('abc', payload('second'), URL, home);

    const files = (await readdir(outboxDir(home))).filter((name) => name.endsWith('.json'));
    expect(files).toEqual(['abc.json']);

    const entry = await readOutboxEntry('abc', home);
    expect(entry).toMatchObject({ kind: 'upsert', payload: { hostname: 'second' } });
  });

  it('lets a delete replace an upsert', async () => {
    await enqueueUpsert('abc', payload(), URL, home);
    await enqueueDelete('abc', URL, home);

    const entry = await readOutboxEntry('abc', home);
    expect(entry).toMatchObject({ kind: 'delete' });
    expect(entry).not.toHaveProperty('payload');
  });

  it('keeps a delete when a late upsert arrives', async () => {
    await enqueueDelete('abc', URL, home);
    await enqueueUpsert('abc', payload(), URL, home);

    const entry = await readOutboxEntry('abc', home);
    expect(entry?.kind).toBe('delete');
    expect(entry?.attempts).toBe(0);
  });

  it('coalesces concurrent enqueues into one file', async () => {
    await Promise.all([
      enqueueUpsert('abc', payload('first'), URL, home),
      enqueueUpsert('abc', payload('second'), URL, home),
    ]);

    const files = (await readdir(outboxDir(home))).filter((name) => name.endsWith('.json'));
    expect(files).toEqual(['abc.json']);
    expect((await listOutboxEntries(home)).length).toBe(1);
  });

  it('lets a concurrent delete win over an upsert', async () => {
    await Promise.all([
      enqueueUpsert('abc', payload(), URL, home),
      enqueueDelete('abc', URL, home),
    ]);

    expect((await readOutboxEntry('abc', home))?.kind).toBe('delete');
  });

  it('writes owner-only files in an owner-only directory', async () => {
    await enqueueUpsert('abc', payload(), URL, home);

    expect((await stat(outboxDir(home))).mode & 0o777).toBe(0o700);
    expect((await stat(outboxPath('abc', home))).mode & 0o777).toBe(0o600);
  });

  it('persists entries across a fresh read', async () => {
    await enqueueUpsert('abc', payload(), URL, home);
    await enqueueDelete('def', URL, home);

    const entries = await listOutboxEntries(home);
    expect(entries.map((entry) => [entry.machineId, entry.kind])).toEqual([
      ['abc', 'upsert'],
      ['def', 'delete'],
    ]);
  });

  it('reads a corrupt file as absent and skips it in the list', async () => {
    await enqueueUpsert('abc', payload(), URL, home);
    await writeFile(outboxPath('bad', home), '{not json');

    expect(await readOutboxEntry('bad', home)).toBeNull();
    expect((await listOutboxEntries(home)).map((entry) => entry.machineId)).toEqual(['abc']);
  });

  it('reads an entry that fails the schema as absent', async () => {
    const invalid = {
      version: 1,
      machineId: 'bad',
      convexUrl: URL,
      kind: 'delete',
      attempts: 0,
      nextAttemptAt: 0,
      updatedAt: 1,
      // A delete must never carry a payload.
      payload: payload(),
    };
    await mkdir(outboxDir(home), { recursive: true });
    await writeFile(outboxPath('bad', home), JSON.stringify(invalid));

    expect(await readOutboxEntry('bad', home)).toBeNull();
    expect(await listOutboxEntries(home)).toEqual([]);
  });

  it('ignores an entry stored under a different machine id', async () => {
    await enqueueUpsert('abc', payload(), URL, home);
    await mkdir(outboxDir(home), { recursive: true });
    await writeFile(outboxPath('def', home), await readFile(outboxPath('abc', home), 'utf8'));

    expect(await readOutboxEntry('def', home)).toBeNull();
    expect((await listOutboxEntries(home)).map((entry) => entry.machineId)).toEqual(['abc']);
  });

  it('records a retryable failure on the current entry', async () => {
    await enqueueUpsert('abc', payload(), URL, home);
    const entry = await readOutboxEntry('abc', home);
    expect(entry).not.toBeNull();
    if (entry === null) return;

    await recordFailure(entry, 'fetch failed', 2_000, home);

    const next = await readOutboxEntry('abc', home);
    expect(next?.attempts).toBe(entry.attempts);
    expect(next?.nextAttemptAt).toBe(2_000);
    expect(next?.lastError).toBe('fetch failed');
  });

  it('does not record an upsert failure over a delete', async () => {
    await enqueueUpsert('abc', payload(), URL, home);
    const entry = await readOutboxEntry('abc', home);
    expect(entry).not.toBeNull();
    if (entry === null) return;

    await enqueueDelete('abc', URL, home);
    await recordFailure(entry, 'fetch failed', 2_000, home);

    expect((await readOutboxEntry('abc', home))?.kind).toBe('delete');
  });

  it('removes the entry it was given and tolerates a missing file', async () => {
    await enqueueUpsert('abc', payload(), URL, home);
    const entry = await readOutboxEntry('abc', home);
    if (entry === null) throw new Error('expected an outbox entry');

    await removeOutboxEntryIfKind('abc', entry.kind, entry.updatedAt, home);
    expect(await readOutboxEntry('abc', home)).toBeNull();
    await expect(
      removeOutboxEntryIfKind('abc', entry.kind, entry.updatedAt, home)
    ).resolves.toBeUndefined();
  });

  it('keeps a delete that replaced the upsert it was given', async () => {
    await enqueueUpsert('abc', payload(), URL, home);
    const sent = await readOutboxEntry('abc', home);
    if (sent === null) throw new Error('expected an outbox entry');

    await enqueueDelete('abc', URL, home);
    await removeOutboxEntryIfKind('abc', sent.kind, sent.updatedAt, home);

    expect((await readOutboxEntry('abc', home))?.kind).toBe('delete');
  });

  it('keeps a newer upsert that replaced the one it was given', async () => {
    await enqueueUpsert('abc', payload('first'), URL, home);
    const sent = await readOutboxEntry('abc', home);
    if (sent === null) throw new Error('expected an outbox entry');
    await writeFile(outboxPath('abc', home), JSON.stringify({ ...sent, updatedAt: 1 }));

    await enqueueUpsert('abc', payload('second'), URL, home);
    await removeOutboxEntryIfKind('abc', sent.kind, 1, home);

    expect(await readOutboxEntry('abc', home)).toMatchObject({
      kind: 'upsert',
      payload: { hostname: 'second' },
    });
  });

  it('leaves no temp file when the write fails', async () => {
    await mkdir(fleetDir(home), { recursive: true });
    await writeFile(outboxDir(home), 'not a directory');
    try {
      await expect(enqueueUpsert('abc', payload(), URL, home)).rejects.toThrow();
      const names = await readdir(fleetDir(home));
      expect(names.filter((name) => name.includes('.tmp.'))).toEqual([]);
      expect((await stat(outboxDir(home))).isFile()).toBe(true);
    } finally {
      await rm(outboxDir(home), { force: true });
    }
  });

  it('writes valid JSON with a version and a backend URL', async () => {
    await enqueueUpsert('abc', payload(), URL, home);
    const raw = JSON.parse(await readFile(outboxPath('abc', home), 'utf8')) as {
      version?: number;
      convexUrl?: string;
    };
    expect(raw.version).toBe(1);
    expect(raw.convexUrl).toBe(URL);
    expect(outboxEntrySchema.safeParse(raw).success).toBe(true);
  });
});
