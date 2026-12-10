import { describe, expect, it } from 'vitest';

import { outboxEntrySchema } from './outbox-entry-schema.js';

const BASE = {
  version: 2,
  machineId: 'abc',
  convexUrl: 'http://127.0.0.1:3210',
  kind: 'delete',
  attempts: 1,
  nextAttemptAt: 1_000,
  updatedAt: 2_000,
} as const;

describe('backend outbox entry schema', () => {
  it('accepts a delete entry', () => {
    expect(outboxEntrySchema.safeParse(BASE).success).toBe(true);
  });

  it('rejects the retired upsert payload', () => {
    expect(
      outboxEntrySchema.safeParse({
        ...BASE,
        kind: 'upsert',
        payload: { hostname: 'host-a' },
      }).success
    ).toBe(false);
  });

  it('rejects an unknown field', () => {
    expect(outboxEntrySchema.safeParse({ ...BASE, credential: 'secret' }).success).toBe(false);
  });

  it('rejects a slice 2 on-disk version', () => {
    expect(outboxEntrySchema.safeParse({ ...BASE, version: 1 }).success).toBe(false);
  });

  it('rejects a fractional attempt count', () => {
    expect(outboxEntrySchema.safeParse({ ...BASE, attempts: 1.5 }).success).toBe(false);
  });

  it('rejects an empty machine id', () => {
    expect(outboxEntrySchema.safeParse({ ...BASE, machineId: '' }).success).toBe(false);
  });
});
