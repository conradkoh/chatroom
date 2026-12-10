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

function fakeSync(): { sync: FleetSync; flushNow: ReturnType<typeof vi.fn> } {
  const flushNow = vi.fn(async () => undefined);
  return {
    sync: {
      start: vi.fn(),
      stop: vi.fn(async () => undefined),
      flushNow,
    },
    flushNow,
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

  it('persists a delete and requests one immediate flush in the daemon', async () => {
    const { sync, flushNow } = fakeSync();

    await daemonSyncPort(sync, URL, home).enqueueDelete('abc');

    expect(await readOutboxEntry('abc', home)).toMatchObject({ kind: 'delete' });
    expect(flushNow).toHaveBeenCalledOnce();
  });

  it('persists without flushing when no daemon owns the outbox', async () => {
    const { sync, flushNow } = fakeSync();
    const port = queueOnlySyncPort(URL, home);

    await port.enqueueUpsert('abc', payload());
    await port.enqueueDelete('def');

    expect(await readOutboxEntry('abc', home)).toMatchObject({ kind: 'upsert' });
    expect(await readOutboxEntry('def', home)).toMatchObject({ kind: 'delete' });
    expect(flushNow).not.toHaveBeenCalled();
    expect(sync.start).not.toHaveBeenCalled();
  });
});
