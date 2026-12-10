import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { OutboxPayload } from './outbox-entry-schema.js';
import { readOutboxEntry } from './outbox-store.js';
import { daemonSyncPort, queueOnlySyncPort } from './sync-port.js';
import type { FleetSync } from './sync-service.js';

const URL = 'http://127.0.0.1:3210';

function payload(): OutboxPayload {
  return {
    hostname: 'host-a',
    os: 'darwin',
    fleetState: 'running',
    fleetImage: 'chatroom-ephemeral:1.0.0',
    fleetCreatedAt: 1_765_350_000_000,
  };
}

function fakeSync(): {
  sync: FleetSync;
  flushNow: ReturnType<typeof vi.fn>;
  flushDelete: ReturnType<typeof vi.fn>;
} {
  const flushNow = vi.fn(async () => undefined);
  const flushDelete = vi.fn(async () => ({ status: 'deleted' as const }));
  return {
    sync: {
      start: vi.fn(),
      stop: vi.fn(async () => undefined),
      flushNow,
      flushDelete,
    },
    flushNow,
    flushDelete,
  };
}

describe('mirror sync port', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'fleet-port-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('persists an upsert and requests one immediate flush in the daemon', async () => {
    const { sync, flushNow } = fakeSync();

    await daemonSyncPort(sync, URL, home).enqueueUpsert('abc', payload());

    expect(await readOutboxEntry('abc', home)).toMatchObject({ kind: 'upsert' });
    expect(flushNow).toHaveBeenCalledOnce();
  });

  it('persists a delete, flushes it and reports the daemon outcome', async () => {
    const { sync, flushNow, flushDelete } = fakeSync();

    const outcome = await daemonSyncPort(sync, URL, home).enqueueDelete('abc');

    expect(await readOutboxEntry('abc', home)).toMatchObject({ kind: 'delete' });
    expect(flushDelete).toHaveBeenCalledOnce();
    expect(flushNow).not.toHaveBeenCalled();
    expect(outcome).toEqual({ status: 'deleted' });
  });

  it('persists without flushing when no daemon owns the outbox', async () => {
    const { sync, flushNow, flushDelete } = fakeSync();
    const port = queueOnlySyncPort(URL, home);

    await port.enqueueUpsert('abc', payload());
    const outcome = await port.enqueueDelete('def');

    expect(await readOutboxEntry('abc', home)).toMatchObject({ kind: 'upsert' });
    expect(await readOutboxEntry('def', home)).toMatchObject({ kind: 'delete' });
    expect(flushNow).not.toHaveBeenCalled();
    expect(flushDelete).not.toHaveBeenCalled();
    expect(outcome).toEqual({ status: 'pending' });
    expect(sync.start).not.toHaveBeenCalled();
  });
});
