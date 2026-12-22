/** Suppresses consecutive payloads that have the same snapshot identity. */
export interface SnapshotGate<TPayload> {
  /** Returns true for a new key and stores it; false when the key equals the last key. */
  accept(payload: TPayload): boolean;
}

export function createSnapshotGate<TPayload>(
  keyOf: (payload: TPayload) => string
): SnapshotGate<TPayload> {
  let lastKey: string | undefined;
  return {
    accept(payload) {
      const key = keyOf(payload);
      if (key === lastKey) return false;
      lastKey = key;
      return true;
    },
  };
}
