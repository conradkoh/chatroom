/**
 * Persistent backend-delete outbox.
 *
 * One JSON file per ephemeral machine id under
 * `~/.chatroom/fleets/<urlHash>/outbox/`. The file holds one pending delete and
 * its retry state. Writes are atomic (temp file then rename) with owner-only
 * modes, so a crash never leaves a half-written entry. A corrupt or unreadable
 * entry reads as absent.
 *
 * Slice 2 also stored upserts here. Slice 3 retired that path: the in-machine
 * daemon owns its machine row, so the host has no identity or state write left.
 */

import * as fs from 'node:fs/promises';

import { FILE_MODE, ensureFleetDir, outboxDir, outboxPath } from '../paths.js';
import { OUTBOX_VERSION, outboxEntrySchema, type OutboxEntry } from './outbox-entry-schema.js';

/** Serialize read-modify-write operations per outbox file. */
const writeChains = new Map<string, Promise<unknown>>();

// fallow-ignore-next-line code-duplication
function serialize<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const previous = writeChains.get(key) ?? Promise.resolve();
  const next = previous.then(operation, operation);
  writeChains.set(key, next);
  void next
    .finally(() => {
      if (writeChains.get(key) === next) writeChains.delete(key);
    })
    // The caller observes the rejection; this branch only cleans the chain map.
    .catch(() => undefined);
  return next;
}

let tempCounter = 0;

/**
 * A version that always advances. Two writes in the same millisecond must not
 * share an `updatedAt`, or a remove for the older entry deletes the newer one.
 */
function nextUpdatedAt(current: OutboxEntry | null): number {
  const now = Date.now();
  return current === null ? now : Math.max(now, current.updatedAt + 1);
}

/** Write one entry atomically with owner-only modes. A failed write leaves no temp file. */
async function writeEntry(entry: OutboxEntry, homeDir?: string, convexUrl?: string): Promise<void> {
  await ensureFleetDir(homeDir, convexUrl);
  const dir = outboxDir(homeDir, convexUrl);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  await fs.chmod(dir, 0o700);

  const path = outboxPath(entry.machineId, homeDir, convexUrl);
  const temp = `${path}.tmp.${process.pid}.${tempCounter++}`;
  try {
    await fs.writeFile(temp, `${JSON.stringify(entry, null, 2)}\n`, { mode: FILE_MODE });
    await fs.rename(temp, path);
    await fs.chmod(path, FILE_MODE);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

/** Read one entry. A missing, corrupt or mismatched file reads as absent. */
// fallow-ignore-next-line complexity
export async function readOutboxEntry(
  machineId: string,
  homeDir?: string,
  convexUrl?: string
): Promise<OutboxEntry | null> {
  let content: string;
  try {
    content = await fs.readFile(outboxPath(machineId, homeDir, convexUrl), 'utf8');
  } catch {
    return null;
  }
  let json: unknown;
  try {
    json = JSON.parse(content);
  } catch {
    return null;
  }
  const parsed = outboxEntrySchema.safeParse(json);
  if (!parsed.success || parsed.data.machineId !== machineId) return null;
  return parsed.data;
}

/** List every readable entry, sorted by machine id. Corrupt files are skipped. */
// fallow-ignore-next-line complexity
export async function listOutboxEntries(
  homeDir?: string,
  convexUrl?: string
): Promise<OutboxEntry[]> {
  let names: string[];
  try {
    names = await fs.readdir(outboxDir(homeDir, convexUrl));
  } catch {
    return [];
  }

  const entries: OutboxEntry[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const entry = await readOutboxEntry(name.slice(0, -'.json'.length), homeDir, convexUrl);
    if (entry !== null) entries.push(entry);
  }
  entries.sort((left, right) => left.machineId.localeCompare(right.machineId));
  return entries;
}

/** Queue a delete. A repeat delete resets the retry position. */
export async function enqueueDelete(
  machineId: string,
  convexUrl: string,
  homeDir?: string
): Promise<void> {
  await serialize(outboxPath(machineId, homeDir, convexUrl), async () => {
    const current = await readOutboxEntry(machineId, homeDir, convexUrl);
    const entry: OutboxEntry = {
      version: OUTBOX_VERSION,
      machineId,
      convexUrl,
      kind: 'delete',
      attempts: 0,
      nextAttemptAt: 0,
      updatedAt: nextUpdatedAt(current),
    };
    await writeEntry(entry, homeDir, convexUrl);
  });
}

/** Persist a retryable failure and its next attempt time. */
export async function recordFailure(
  entry: OutboxEntry,
  error: string,
  nextAttemptAt: number,
  homeDir?: string,
  convexUrl?: string
): Promise<void> {
  await serialize(outboxPath(entry.machineId, homeDir, convexUrl), async () => {
    const current = await readOutboxEntry(entry.machineId, homeDir, convexUrl);
    if (current === null || current.kind !== entry.kind) return;
    const next: OutboxEntry = {
      ...current,
      attempts: entry.attempts,
      nextAttemptAt,
      updatedAt: nextUpdatedAt(current),
      lastError: error,
    };
    await writeEntry(next, homeDir, convexUrl);
  });
}

/**
 * Remove one entry only when the stored file still holds the entry that was
 * sent. A missing or re-queued file is not an error.
 */
export async function removeOutboxEntryIfKind(
  machineId: string,
  kind: OutboxEntry['kind'],
  updatedAt: number,
  homeDir?: string,
  convexUrl?: string
): Promise<void> {
  await serialize(outboxPath(machineId, homeDir, convexUrl), async () => {
    const current = await readOutboxEntry(machineId, homeDir, convexUrl);
    if (current === null || current.kind !== kind || current.updatedAt !== updatedAt) return;
    await fs.rm(outboxPath(machineId, homeDir, convexUrl), { force: true });
  });
}
