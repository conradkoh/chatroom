import type {
  TaskDeliverySnapshot,
  TaskDeliverySnapshotStats,
  TaskDeliverySnapshotStore,
} from '../../service/ports/task-delivery-snapshot.js';

const DEFAULT_TTL_MS = 60_000;
const DEFAULT_MAX_ENTRIES = 200;

function normalizeRole(role: string): string {
  return role.trim().toLowerCase();
}

/** Key prefix shared by every snapshot of one role. */
function rolePrefix(chatroomId: string, role: string): string {
  return `${chatroomId}\u0000${normalizeRole(role)}\u0000`;
}

function snapshotKey(args: { chatroomId: string; role: string; taskId: string }): string {
  return `${rolePrefix(args.chatroomId, args.role)}${args.taskId}`;
}

export interface InMemoryTaskDeliverySnapshotStoreOptions {
  ttlMs?: number;
  maxEntries?: number;
  now?: () => number;
}

/**
 * Bounded, TTL-expiring in-memory snapshot store. Snapshots are derived,
 * expendable data: no disk writes and no cross-restart persistence.
 */
export function createInMemoryTaskDeliverySnapshotStore(
  options: InMemoryTaskDeliverySnapshotStoreOptions = {}
): TaskDeliverySnapshotStore {
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
  const now = options.now ?? Date.now;
  const entries = new Map<string, TaskDeliverySnapshot>();
  let hits = 0;
  let misses = 0;
  let evictions = 0;

  const removeEntry = (key: string): boolean => {
    const removed = entries.delete(key);
    if (removed) evictions += 1;
    return removed;
  };

  return {
    put({ chatroomId, role, taskId, snapshot }) {
      const key = snapshotKey({ chatroomId, role, taskId });
      if (entries.has(key)) {
        entries.delete(key);
      } else {
        while (entries.size >= maxEntries) {
          const oldest = entries.keys().next().value;
          if (oldest === undefined) break;
          removeEntry(oldest);
        }
      }
      entries.set(key, snapshot);
    },
    get(args) {
      const key = snapshotKey(args);
      const snapshot = entries.get(key);
      if (snapshot === undefined) {
        misses += 1;
        return undefined;
      }
      if (now() - snapshot.stagedAt >= ttlMs) {
        removeEntry(key);
        misses += 1;
        return undefined;
      }
      // Keep recently read entries at the newest position for capacity eviction.
      entries.delete(key);
      entries.set(key, snapshot);
      hits += 1;
      return snapshot;
    },
    peek(args) {
      const snapshot = entries.get(snapshotKey(args));
      if (snapshot === undefined) return undefined;
      if (now() - snapshot.stagedAt >= ttlMs) return undefined;
      return snapshot;
    },
    evict(args) {
      removeEntry(snapshotKey(args));
    },
    evictRole({ chatroomId, role }) {
      const prefix = rolePrefix(chatroomId, role);
      for (const key of [...entries.keys()]) {
        if (key.startsWith(prefix)) removeEntry(key);
      }
    },
    countForRole({ chatroomId, role }) {
      const prefix = rolePrefix(chatroomId, role);
      let count = 0;
      for (const key of entries.keys()) if (key.startsWith(prefix)) count += 1;
      return count;
    },
    stats(): TaskDeliverySnapshotStats {
      return { hits, misses, evictions, size: entries.size };
    },
  };
}
