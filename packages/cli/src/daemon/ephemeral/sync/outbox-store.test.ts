import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fleetDir, outboxDir, outboxPath } from '../paths.js';
import { OUTBOX_VERSION, outboxEntrySchema } from './outbox-entry-schema.js';
import {
  enqueueDelete,
  listOutboxEntries,
  readOutboxEntry,
  recordFailure,
  removeOutboxEntryIfKind,
} from './outbox-store.js';

const URL = 'http://127.0.0.1:3210';

describe('backend delete outbox', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'fleet-outbox-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('keeps one file per machine', async () => {
    await enqueueDelete('abc', URL, home);
    await enqueueDelete('abc', URL, home);

    const files = (await readdir(outboxDir(home, URL))).filter((name) => name.endsWith('.json'));
    expect(files).toEqual(['abc.json']);
    expect(await readOutboxEntry('abc', home, URL)).toMatchObject({ kind: 'delete', attempts: 0 });
  });

  it('writes owner-only files in an owner-only directory', async () => {
    await enqueueDelete('abc', URL, home);

    expect((await stat(outboxDir(home, URL))).mode & 0o777).toBe(0o700);
    expect((await stat(outboxPath('abc', home, URL))).mode & 0o777).toBe(0o600);
  });

  it('persists entries across a fresh read', async () => {
    await enqueueDelete('abc', URL, home);
    await enqueueDelete('def', URL, home);

    const entries = await listOutboxEntries(home, URL);
    expect(entries.map((entry) => [entry.machineId, entry.kind])).toEqual([
      ['abc', 'delete'],
      ['def', 'delete'],
    ]);
  });

  it('reads a corrupt file as absent and skips it in the list', async () => {
    await enqueueDelete('abc', URL, home);
    await writeFile(outboxPath('bad', home, URL), '{not json');

    expect(await readOutboxEntry('bad', home, URL)).toBeNull();
    expect((await listOutboxEntries(home, URL)).map((entry) => entry.machineId)).toEqual(['abc']);
  });

  it('reads a slice 2 upsert file as absent', async () => {
    await mkdir(outboxDir(home, URL), { recursive: true });
    await writeFile(
      outboxPath('bad', home, URL),
      JSON.stringify({
        version: 1,
        machineId: 'bad',
        convexUrl: URL,
        kind: 'upsert',
        attempts: 0,
        nextAttemptAt: 0,
        updatedAt: 1,
        payload: {
          hostname: 'host-a',
          os: 'darwin',
          fleetState: 'running',
          fleetImage: 'chatroom-ephemeral:1.0.0',
          fleetCreatedAt: 1,
        },
      })
    );

    expect(await readOutboxEntry('bad', home, URL)).toBeNull();
    expect(await listOutboxEntries(home, URL)).toEqual([]);
  });

  it('ignores an entry stored under a different machine id', async () => {
    await enqueueDelete('abc', URL, home);
    await mkdir(outboxDir(home, URL), { recursive: true });
    await writeFile(
      outboxPath('def', home, URL),
      await readFile(outboxPath('abc', home, URL), 'utf8')
    );

    expect(await readOutboxEntry('def', home, URL)).toBeNull();
    expect((await listOutboxEntries(home, URL)).map((entry) => entry.machineId)).toEqual(['abc']);
  });

  it('records a retryable failure on the current entry', async () => {
    await enqueueDelete('abc', URL, home);
    const entry = await readOutboxEntry('abc', home, URL);
    expect(entry).not.toBeNull();
    if (entry === null) return;

    await recordFailure(entry, 'fetch failed', 2_000, home, URL);

    const next = await readOutboxEntry('abc', home, URL);
    expect(next?.attempts).toBe(entry.attempts);
    expect(next?.nextAttemptAt).toBe(2_000);
    expect(next?.lastError).toBe('fetch failed');
  });

  it('removes the entry it was given and tolerates a missing file', async () => {
    await enqueueDelete('abc', URL, home);
    const entry = await readOutboxEntry('abc', home, URL);
    if (entry === null) throw new Error('expected an outbox entry');

    await removeOutboxEntryIfKind('abc', entry.kind, entry.updatedAt, home, URL);
    expect(await readOutboxEntry('abc', home, URL)).toBeNull();
    await expect(
      removeOutboxEntryIfKind('abc', entry.kind, entry.updatedAt, home, URL)
    ).resolves.toBeUndefined();
  });

  it('keeps a newer delete that replaced the entry it was given', async () => {
    await enqueueDelete('abc', URL, home);
    const sent = await readOutboxEntry('abc', home, URL);
    if (sent === null) throw new Error('expected an outbox entry');

    await enqueueDelete('abc', URL, home);
    await removeOutboxEntryIfKind('abc', sent.kind, sent.updatedAt, home, URL);

    expect(await readOutboxEntry('abc', home, URL)).not.toBeNull();
  });

  it('gives a re-queued delete a newer version when the clock stands still', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    try {
      await enqueueDelete('abc', URL, home);
      const sent = await readOutboxEntry('abc', home, URL);
      if (sent === null) throw new Error('expected an outbox entry');

      await enqueueDelete('abc', URL, home);
      const reQueued = await readOutboxEntry('abc', home, URL);

      expect(reQueued?.updatedAt).toBeGreaterThan(sent.updatedAt);
    } finally {
      clock.mockRestore();
    }
  });

  it('gives a recorded failure a newer version when the clock stands still', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    try {
      await enqueueDelete('abc', URL, home);
      const sent = await readOutboxEntry('abc', home, URL);
      if (sent === null) throw new Error('expected an outbox entry');

      await recordFailure(sent, 'fetch failed', 2_000, home, URL);
      const failed = await readOutboxEntry('abc', home, URL);

      expect(failed?.updatedAt).toBeGreaterThan(sent.updatedAt);
    } finally {
      clock.mockRestore();
    }
  });

  it('keeps the version ahead when the clock moves backwards', async () => {
    await mkdir(outboxDir(home, URL), { recursive: true });
    await writeFile(
      outboxPath('abc', home, URL),
      JSON.stringify({
        version: OUTBOX_VERSION,
        machineId: 'abc',
        convexUrl: URL,
        kind: 'delete',
        attempts: 0,
        nextAttemptAt: 0,
        updatedAt: 5_000,
      })
    );
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    try {
      await enqueueDelete('abc', URL, home);
      const reQueued = await readOutboxEntry('abc', home, URL);

      expect(reQueued?.updatedAt).toBe(5_001);
    } finally {
      clock.mockRestore();
    }
  });

  it('leaves no temp file when the write fails', async () => {
    await mkdir(fleetDir(home, URL), { recursive: true });
    await writeFile(outboxDir(home, URL), 'not a directory');
    try {
      await expect(enqueueDelete('abc', URL, home)).rejects.toThrow();
      const names = await readdir(fleetDir(home, URL));
      expect(names.filter((name) => name.includes('.tmp.'))).toEqual([]);
      expect((await stat(outboxDir(home, URL))).isFile()).toBe(true);
    } finally {
      await rm(outboxDir(home, URL), { force: true });
    }
  });

  it('writes valid JSON with the current version and the backend URL', async () => {
    await enqueueDelete('abc', URL, home);
    const raw = JSON.parse(await readFile(outboxPath('abc', home, URL), 'utf8')) as {
      version?: number;
      convexUrl?: string;
    };
    expect(raw.version).toBe(2);
    expect(raw.convexUrl).toBe(URL);
    expect(outboxEntrySchema.safeParse(raw).success).toBe(true);
  });
});
