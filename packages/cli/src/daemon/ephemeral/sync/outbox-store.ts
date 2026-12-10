/**
 * Persistent mirror outbox.
 *
 * One JSON file per ephemeral machine id under `~/.chatroom/fleet/outbox/`. The
 * file holds the latest desired backend outcome, not a log:
 *
 * - a delete always replaces an upsert, because a deleted machine is terminal;
 * - an upsert never replaces a delete, so a retried state write cannot
 *   resurrect a machine that the host already deleted;
 * - writes are atomic (temp file then rename) with owner-only modes, so a
 *   crash never leaves a half-written entry.
 *
 * A corrupt or unreadable entry reads as absent. The fleet heartbeat re-enqueues
 * an upsert for every local record, so the next beat repairs the gap.
 */

import * as fs from 'node:fs/promises';

import { FILE_MODE, ensureFleetDir, outboxDir, outboxPath } from '../paths.js';
import {
  OUTBOX_VERSION,
  outboxEntrySchema,
  type OutboxDeleteEntry,
  type OutboxEntry,
  type OutboxPayload,
  type OutboxUpsertEntry,
} from './outbox-entry-schema.js';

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

/** Write one entry atomically with owner-only modes. A failed write leaves no temp file. */
async function writeEntry(entry: OutboxEntry, homeDir?: string): Promise<void> {
  await ensureFleetDir(homeDir);
  const dir = outboxDir(homeDir);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  await fs.chmod(dir, 0o700);

  const path = outboxPath(entry.machineId, homeDir);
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
// fallow-ignore-next-line unused-export, complexity
export async function readOutboxEntry(
  machineId: string,
  homeDir?: string
): Promise<OutboxEntry | null> {
  let content: string;
  try {
    content = await fs.readFile(outboxPath(machineId, homeDir), 'utf8');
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
export async function listOutboxEntries(homeDir?: string): Promise<OutboxEntry[]> {
  let names: string[];
  try {
    names = await fs.readdir(outboxDir(homeDir));
  } catch {
    return [];
  }

  const entries: OutboxEntry[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const entry = await readOutboxEntry(name.slice(0, -'.json'.length), homeDir);
    if (entry !== null) entries.push(entry);
  }
  entries.sort((left, right) => left.machineId.localeCompare(right.machineId));
  return entries;
}

/**
 * Queue an upsert. A pending delete wins: a state write never resurrects a
 * machine that the host deleted.
 */
export async function enqueueUpsert(
  machineId: string,
  payload: OutboxPayload,
  convexUrl: string,
  homeDir?: string
): Promise<void> {
  await serialize(outboxPath(machineId, homeDir), async () => {
    const existing = await readOutboxEntry(machineId, homeDir);
    if (existing?.kind === 'delete') return;
    const entry: OutboxUpsertEntry = {
      version: OUTBOX_VERSION,
      machineId,
      convexUrl,
      kind: 'upsert',
      attempts: 0,
      nextAttemptAt: 0,
      updatedAt: Date.now(),
      payload,
    };
    await writeEntry(entry, homeDir);
  });
}

/** Queue a delete. A delete replaces any pending upsert and resets its backoff. */
export async function enqueueDelete(
  machineId: string,
  convexUrl: string,
  homeDir?: string
): Promise<void> {
  await serialize(outboxPath(machineId, homeDir), async () => {
    const entry: OutboxDeleteEntry = {
      version: OUTBOX_VERSION,
      machineId,
      convexUrl,
      kind: 'delete',
      attempts: 0,
      nextAttemptAt: 0,
      updatedAt: Date.now(),
    };
    await writeEntry(entry, homeDir);
  });
}

/**
 * Persist a retryable failure and its next attempt time. A delete that replaced
 * the entry while the attempt was in flight is kept as a delete.
 */
export async function recordFailure(
  entry: OutboxEntry,
  error: string,
  nextAttemptAt: number,
  homeDir?: string
): Promise<void> {
  await serialize(outboxPath(entry.machineId, homeDir), async () => {
    const current = await readOutboxEntry(entry.machineId, homeDir);
    if (current === null || current.kind !== entry.kind) return;
    const next: OutboxEntry = {
      ...current,
      attempts: entry.attempts,
      nextAttemptAt,
      updatedAt: Date.now(),
      lastError: error,
    };
    await writeEntry(next, homeDir);
  });
}

/** Remove one entry. A missing file is not an error. */
export async function removeOutboxEntry(machineId: string, homeDir?: string): Promise<void> {
  await serialize(outboxPath(machineId, homeDir), async () => {
    await fs.rm(outboxPath(machineId, homeDir), { force: true });
  });
}
