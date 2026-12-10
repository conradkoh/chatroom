import { describe, expect, it } from 'vitest';

import { outboxEntrySchema } from './outbox-entry-schema.js';

const BASE = {
  version: 1,
  machineId: 'abc',
  convexUrl: 'http://127.0.0.1:3210',
  attempts: 1,
  nextAttemptAt: 1_000,
  updatedAt: 2_000,
} as const;

const PAYLOAD = {
  hostname: 'host-a',
  os: 'darwin',
  fleetState: 'running',
  fleetImage: 'chatroom-ephemeral:1.0.0',
  fleetCreatedAt: 1_765_350_000_000,
} as const;

describe('mirror outbox entry schema', () => {
  it('accepts an upsert that carries a payload', () => {
    const result = outboxEntrySchema.safeParse({ ...BASE, kind: 'upsert', payload: PAYLOAD });
    expect(result.success).toBe(true);
  });

  it('accepts a delete without a payload', () => {
    const result = outboxEntrySchema.safeParse({ ...BASE, kind: 'delete' });
    expect(result.success).toBe(true);
  });

  it('rejects an upsert with no payload', () => {
    expect(outboxEntrySchema.safeParse({ ...BASE, kind: 'upsert' }).success).toBe(false);
  });

  it('rejects a delete that carries a payload', () => {
    expect(outboxEntrySchema.safeParse({ ...BASE, kind: 'delete', payload: PAYLOAD }).success).toBe(
      false
    );
  });

  it('rejects an unknown field', () => {
    expect(
      outboxEntrySchema.safeParse({ ...BASE, kind: 'delete', credential: 'secret' }).success
    ).toBe(false);
  });

  it('rejects a different on-disk version', () => {
    expect(outboxEntrySchema.safeParse({ ...BASE, version: 2, kind: 'delete' }).success).toBe(
      false
    );
  });

  it('rejects a fractional attempt count', () => {
    expect(outboxEntrySchema.safeParse({ ...BASE, attempts: 1.5, kind: 'delete' }).success).toBe(
      false
    );
  });

  it('rejects an empty host field', () => {
    expect(
      outboxEntrySchema.safeParse({
        ...BASE,
        kind: 'upsert',
        payload: { ...PAYLOAD, hostname: '' },
      }).success
    ).toBe(false);
  });
});
