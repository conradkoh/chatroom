import { describe, expect, it, vi } from 'vitest';

import { createSnapshotGate } from './snapshot-gate.js';

describe('createSnapshotGate', () => {
  it('accepts the first payload, suppresses the same key, and accepts a changed key', () => {
    const gate = createSnapshotGate<{ key: string }>((payload) => payload.key);

    expect(gate.accept({ key: 'a' })).toBe(true);
    expect(gate.accept({ key: 'a' })).toBe(false);
    expect(gate.accept({ key: 'b' })).toBe(true);
    expect(gate.accept({ key: 'b' })).toBe(false);
  });

  it('calls keyOf once per accept', () => {
    const keyOf = vi.fn((payload: { key: string }) => payload.key);
    const gate = createSnapshotGate<{ key: string }>(keyOf);

    gate.accept({ key: 'a' });
    gate.accept({ key: 'a' });
    expect(keyOf).toHaveBeenCalledTimes(2);
  });
});
