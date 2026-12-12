import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { enqueueRecordDelete } from './enqueue-delete.js';
import { enqueueDelete, readOutboxEntry } from './outbox-store.js';

const BACKEND = 'http://127.0.0.1:3210';

describe('enqueueRecordDelete', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'fleet-payload-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('queues one delete and no other write', async () => {
    const queued: string[] = [];
    const outcome = await enqueueRecordDelete(
      {
        enqueueDelete: async (machineId) => {
          queued.push(machineId);
          return { status: 'pending' };
        },
      },
      '0123456789ab'
    );

    expect(queued).toEqual(['0123456789ab']);
    expect(outcome).toEqual({ status: 'pending' });
  });

  it('warns and reports skipped when the queue fails', async () => {
    const warnings: string[] = [];
    const outcome = await enqueueRecordDelete(
      {
        enqueueDelete: async () => {
          throw new Error('outbox unavailable');
        },
      },
      'abc',
      (message) => warnings.push(message)
    );

    expect(outcome).toEqual({
      status: 'skipped',
      reason: 'could not queue the backend delete: outbox unavailable',
    });
    expect(warnings[0]).toContain('outbox unavailable');
  });

  it('writes a delete entry for the queued machine', async () => {
    await enqueueRecordDelete(
      {
        enqueueDelete: async (machineId) => {
          await enqueueDelete(machineId, BACKEND, home);
          return { status: 'pending' };
        },
      },
      'abc'
    );

    expect(await readOutboxEntry('abc', home, BACKEND)).toMatchObject({ kind: 'delete' });
  });
});
