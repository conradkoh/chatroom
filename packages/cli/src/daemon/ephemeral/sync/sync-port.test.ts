import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readOutboxEntry } from './outbox-store.js';
import { daemonSyncPort, queueOnlySyncPort } from './sync-port.js';
import type { FleetSync } from './sync-service.js';

const URL = 'http://127.0.0.1:3210';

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

describe('backend delete port', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'fleet-port-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('persists a delete, flushes it and reports the daemon outcome', async () => {
    const { sync, flushNow, flushDelete } = fakeSync();

    const outcome = await daemonSyncPort(sync, URL, home).enqueueDelete('abc');

    expect(await readOutboxEntry('abc', home, URL)).toMatchObject({ kind: 'delete' });
    expect(flushDelete).toHaveBeenCalledOnce();
    expect(flushNow).not.toHaveBeenCalled();
    expect(outcome).toEqual({ status: 'deleted' });
  });

  it('persists without flushing when no daemon owns the outbox', async () => {
    const { flushNow, flushDelete } = fakeSync();
    const port = queueOnlySyncPort(URL, home);

    const outcome = await port.enqueueDelete('def');

    expect(await readOutboxEntry('def', home, URL)).toMatchObject({ kind: 'delete' });
    expect(flushNow).not.toHaveBeenCalled();
    expect(flushDelete).not.toHaveBeenCalled();
    expect(outcome).toEqual({ status: 'pending' });
  });

  it('keeps one port operation only', () => {
    const port = queueOnlySyncPort(URL, home);
    expect(Object.keys(port)).toEqual(['enqueueDelete']);
  });
});
