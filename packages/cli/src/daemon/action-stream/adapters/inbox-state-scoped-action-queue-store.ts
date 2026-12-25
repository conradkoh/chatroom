/**
 * Durable SQLite adapter for the scoped action queue.
 *
 * Queue rows and the accepted sequence live in the inbox state table under
 * their own inbox types. Zod schemas validate persisted JSON here in the
 * infrastructure layer so the dispatcher use case receives typed entities.
 */

import { z } from 'zod';

import type { InboxStateStore } from '../../infrastructure/repository/inbox-state/inbox-state-store.js';
import type {
  MachineActionScopeQueueState,
  ScopedActionQueueStore,
  SequencedActionEntry,
} from '../domain/entities/scope-queue.js';

const QUEUE_INBOX_TYPE = 'machine-action-queue';
const ACCEPTED_INBOX_TYPE = 'machine-action-accepted';
/** Must match MACHINE_ACTION_SCOPE_QUEUE_VERSION in domain/entities. */
const QUEUE_STATE_VERSION = 1 as const;

const storedQueueEntrySchema = z.object({
  seq: z.number().int().nonnegative(),
  entry: z.unknown(),
  attempts: z.number().int().nonnegative(),
  enqueuedAt: z.number(),
  lastError: z.string().optional(),
});

const storedDeadLetterSchema = z.object({
  seq: z.number().int().nonnegative(),
  entry: z.unknown(),
  attempts: z.number().int().nonnegative(),
  failedAt: z.number(),
  error: z.string(),
});

const scopeStateSchema = z.object({
  version: z.literal(QUEUE_STATE_VERSION),
  entries: z.array(storedQueueEntrySchema),
  deadLetters: z.array(storedDeadLetterSchema),
});

const acceptedStateSchema = z.object({
  lastAcceptedSeq: z.number().int().nonnegative(),
});

function parseScopeState<TEntry extends SequencedActionEntry>(
  scopeKey: string,
  raw: unknown
): MachineActionScopeQueueState<TEntry> | null {
  const parsed = scopeStateSchema.safeParse(raw);
  if (!parsed.success) {
    console.warn(
      `[machine-action-queue-store] ignoring malformed queue state for ${scopeKey}: ${parsed.error.message}`
    );
    return null;
  }
  return {
    version: QUEUE_STATE_VERSION,
    entries: parsed.data.entries
      .map((entry) => ({ ...entry, entry: entry.entry as TEntry }))
      .sort((left, right) => left.seq - right.seq),
    deadLetters: parsed.data.deadLetters.map((dead) => ({
      ...dead,
      entry: dead.entry as TEntry,
    })),
  };
}

/** Creates a scoped action queue store backed by the daemon's inbox SQLite store. */
export function createScopedActionQueueStore(store: InboxStateStore): ScopedActionQueueStore {
  return {
    loadAcceptedSeq(machineId) {
      const record = store.get({ inboxType: ACCEPTED_INBOX_TYPE, scopeKey: machineId });
      if (record === null) return 0;
      const parsed = acceptedStateSchema.safeParse(record.state);
      if (!parsed.success) {
        console.warn(
          `[machine-action-queue-store] ignoring malformed accepted cursor: ${parsed.error.message}`
        );
        return 0;
      }
      return parsed.data.lastAcceptedSeq;
    },
    saveAcceptedSeq(machineId, seq) {
      store.save({ inboxType: ACCEPTED_INBOX_TYPE, scopeKey: machineId }, { lastAcceptedSeq: seq });
    },
    loadScope<TEntry extends SequencedActionEntry>(scopeKey: string) {
      const record = store.get({ inboxType: QUEUE_INBOX_TYPE, scopeKey });
      if (record === null) return null;
      return parseScopeState<TEntry>(scopeKey, record.state);
    },
    saveScope(scopeKey, state) {
      store.save({ inboxType: QUEUE_INBOX_TYPE, scopeKey }, state);
    },
    listScopeKeys() {
      return store.query({ inboxType: QUEUE_INBOX_TYPE }).map((record) => record.scopeKey);
    },
  };
}
