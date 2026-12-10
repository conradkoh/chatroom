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

const OUTBOX_VERSION = 1;

export type OutboxKind = 'upsert' | 'delete';

/** The host-side machine fields that the backend mirrors. */
export interface OutboxPayload {
  hostname: string;
  os: string;
  fleetState: 'running' | 'stopped';
  fleetImage: string;
  fleetCreatedAt: number;
}

/** One pending mirror entry. `payload` is present only for an upsert. */
export interface OutboxEntry {
  version: 1;
  machineId: string;
  convexUrl: string;
  kind: OutboxKind;
  attempts: number;
  nextAttemptAt: number;
  updatedAt: number;
  payload?: OutboxPayload;
  lastError?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

// fallow-ignore-next-line complexity
function parsePayload(raw: unknown): OutboxPayload | null {
  if (!isRecord(raw)) return null;
  if (!isNonEmptyString(raw['hostname'])) return null;
  if (!isNonEmptyString(raw['os'])) return null;
  if (raw['fleetState'] !== 'running' && raw['fleetState'] !== 'stopped') return null;
  if (!isNonEmptyString(raw['fleetImage'])) return null;
  if (!isFiniteNumber(raw['fleetCreatedAt'])) return null;
  return {
    hostname: raw['hostname'],
    os: raw['os'],
    fleetState: raw['fleetState'],
    fleetImage: raw['fleetImage'],
    fleetCreatedAt: raw['fleetCreatedAt'],
  };
}

// fallow-ignore-next-line complexity
function parseEntry(raw: unknown): OutboxEntry | null {
  if (!isRecord(raw)) return null;
  if (raw['version'] !== OUTBOX_VERSION) return null;
  if (!isNonEmptyString(raw['machineId'])) return null;
  if (!isNonEmptyString(raw['convexUrl'])) return null;
  if (raw['kind'] !== 'upsert' && raw['kind'] !== 'delete') return null;
  if (!isFiniteNumber(raw['attempts']) || raw['attempts'] < 0) return null;
  if (!isFiniteNumber(raw['nextAttemptAt'])) return null;
  if (!isFiniteNumber(raw['updatedAt'])) return null;

  const entry: OutboxEntry = {
    version: OUTBOX_VERSION,
    machineId: raw['machineId'],
    convexUrl: raw['convexUrl'],
    kind: raw['kind'],
    attempts: Math.floor(raw['attempts']),
    nextAttemptAt: raw['nextAttemptAt'],
    updatedAt: raw['updatedAt'],
  };
  if (raw['kind'] === 'upsert') {
    const payload = parsePayload(raw['payload']);
    if (payload === null) return null;
    entry.payload = payload;
  }
  if (isNonEmptyString(raw['lastError'])) entry.lastError = raw['lastError'];
  return entry;
}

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
  try {
    const entry = parseEntry(JSON.parse(content));
    if (entry === null || entry.machineId !== machineId) return null;
    return entry;
  } catch {
    return null;
  }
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
    await writeEntry(
      {
        version: OUTBOX_VERSION,
        machineId,
        convexUrl,
        kind: 'upsert',
        attempts: 0,
        nextAttemptAt: 0,
        updatedAt: Date.now(),
        payload,
      },
      homeDir
    );
  });
}

/** Queue a delete. A delete replaces any pending upsert and resets its backoff. */
export async function enqueueDelete(
  machineId: string,
  convexUrl: string,
  homeDir?: string
): Promise<void> {
  await serialize(outboxPath(machineId, homeDir), async () => {
    await writeEntry(
      {
        version: OUTBOX_VERSION,
        machineId,
        convexUrl,
        kind: 'delete',
        attempts: 0,
        nextAttemptAt: 0,
        updatedAt: Date.now(),
      },
      homeDir
    );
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
