import { describe, expect, it } from 'vitest';

import { logDimensionsInputSchema, logHistoryInputSchema } from './schemas.js';

describe('logHistoryInputSchema', () => {
  it('preserves timestamp bounds', () => {
    const parsed = logHistoryInputSchema.parse({
      fromTimestamp: 1000,
      toTimestamp: 2000,
      chatroomId: 'room1',
    });
    expect(parsed.fromTimestamp).toBe(1000);
    expect(parsed.toTimestamp).toBe(2000);
  });
  it('omits unknown keys', () => {
    expect(
      logHistoryInputSchema.parse({
        chatroomId: 'room1',
        afterId: 1,
        fromTimestamp: 1000,
        toTimestamp: 2000,
        bogus: 'x',
      })
    ).toEqual({
      chatroomId: 'room1',
      afterId: 1,
      fromTimestamp: 1000,
      toTimestamp: 2000,
    });
  });
  it('rejects a payload without both time bounds', () => {
    expect(logHistoryInputSchema.safeParse({ chatroomId: 'room1' }).success).toBe(false);
    expect(
      logHistoryInputSchema.safeParse({ chatroomId: 'room1', fromTimestamp: 1000 }).success
    ).toBe(false);
    expect(
      logHistoryInputSchema.safeParse({ chatroomId: 'room1', toTimestamp: 2000 }).success
    ).toBe(false);
    expect(logDimensionsInputSchema.safeParse({ chatroomId: 'room1' }).success).toBe(false);
    expect(
      logDimensionsInputSchema.safeParse({ chatroomId: 'room1', fromTimestamp: 1000 }).success
    ).toBe(false);
    expect(
      logDimensionsInputSchema.safeParse({ chatroomId: 'room1', toTimestamp: 2000 }).success
    ).toBe(false);
  });
  it('accepts a payload with both time bounds', () => {
    expect(
      logHistoryInputSchema.parse({ chatroomId: 'room1', fromTimestamp: 1000, toTimestamp: 2000 })
    ).toMatchObject({ fromTimestamp: 1000, toTimestamp: 2000 });
    expect(
      logDimensionsInputSchema.parse({
        chatroomId: 'room1',
        fromTimestamp: 1000,
        toTimestamp: 2000,
      })
    ).toMatchObject({ fromTimestamp: 1000, toTimestamp: 2000 });
  });
});
