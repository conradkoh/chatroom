/**
 * Fleet state file.
 *
 * The state file is versioned JSON at
 * `~/.chatroom/fleets/<urlHash>/state.json` — one file per Convex URL. It holds
 * one fleet id and one record per ephemeral machine. Version 2 stores records
 * under `machines`; a version 1 file under `containers` is read and mapped.
 * Writes are atomic (temp file then rename) and serialized per file, so two
 * concurrent creates cannot interleave a read-modify-write.
 *
 * A missing or corrupt file is not fatal. The reader starts from an empty
 * record set with a freshly minted fleet id and returns a warning. Each
 * container carries the fleet id of the state file that created it, so a new
 * id no longer matches the old containers. Restore the file, or remove those
 * containers through Docker.
 */

import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';

import { FILE_MODE, ensureFleetDir, statePath } from '../paths.js';

const STATE_VERSION = '2';
const LEGACY_STATE_VERSION = '1';

export type RecordedState = 'running' | 'stopped' | 'orphaned';

export interface MachineRecord {
  id: string;
  type: 'docker';
  image: string;
  createdAt: string;
  recordedState: RecordedState;
  recordedAt: string;
  /** Name of the probe credential file that belongs to this ephemeral machine. */
  credentialId: string;
  /** Name of the machine credential file. Absent on a slice 2 record. */
  authCredentialId?: string;
  /** Name of the host GitHub token file. Absent when the host had no token. */
  githubTokenId?: string;
  /**
   * The ephemeral chatroom whose copied workspace this machine mounts. Delete
   * removes `~/.chatroom/fleets/<urlHash>/workspaces/<id>` with the machine.
   */
  ephemeralChatroomId?: string;
}

export interface FleetState {
  version: '2';
  fleetId: string;
  updatedAt: string;
  machines: Record<string, MachineRecord>;
}

export interface FleetStateRead {
  state: FleetState;
  warning?: string;
}

function emptyState(fleetId: string = randomUUID()): FleetState {
  return { version: STATE_VERSION, fleetId, updatedAt: new Date().toISOString(), machines: {} };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isRecordedState(value: unknown): value is RecordedState {
  return value === 'running' || value === 'stopped' || value === 'orphaned';
}

// fallow-ignore-next-line complexity
function parseRecord(raw: unknown): MachineRecord | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== 'string' || raw.id.length === 0) return null;
  if (raw.type !== 'docker') return null;
  if (typeof raw.image !== 'string') return null;
  if (typeof raw.createdAt !== 'string') return null;
  if (!isRecordedState(raw.recordedState)) return null;
  if (typeof raw.recordedAt !== 'string') return null;
  if (typeof raw.credentialId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(raw.credentialId)) {
    return null;
  }
  const authCredentialId =
    typeof raw.authCredentialId === 'string' && /^[A-Za-z0-9_-]+$/.test(raw.authCredentialId)
      ? raw.authCredentialId
      : undefined;
  const githubTokenId =
    typeof raw.githubTokenId === 'string' && /^[A-Za-z0-9_-]+$/.test(raw.githubTokenId)
      ? raw.githubTokenId
      : undefined;
  const ephemeralChatroomId =
    typeof raw.ephemeralChatroomId === 'string' && /^[A-Za-z0-9_-]+$/.test(raw.ephemeralChatroomId)
      ? raw.ephemeralChatroomId
      : undefined;
  return {
    id: raw.id,
    type: 'docker',
    image: raw.image,
    createdAt: raw.createdAt,
    recordedState: raw.recordedState,
    recordedAt: raw.recordedAt,
    credentialId: raw.credentialId,
    ...(authCredentialId === undefined ? {} : { authCredentialId }),
    ...(githubTokenId === undefined ? {} : { githubTokenId }),
    ...(ephemeralChatroomId === undefined ? {} : { ephemeralChatroomId }),
  };
}

function parseRecords(raw: Record<string, unknown>): Record<string, MachineRecord> | null {
  const machines: Record<string, MachineRecord> = {};
  for (const [id, value] of Object.entries(raw)) {
    const record = parseRecord(value);
    if (record === null || record.id !== id) return null;
    machines[id] = record;
  }
  return machines;
}

// fallow-ignore-next-line complexity
function parseState(raw: unknown): FleetState | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.fleetId !== 'string' || raw.fleetId.length === 0) return null;

  // Version 1 stored the records under `containers`. Map them to `machines`
  // so an existing fleet survives the rename. The next write stores version 2.
  const recordsField = raw.version === LEGACY_STATE_VERSION ? raw.containers : raw.machines;
  if (raw.version !== STATE_VERSION && raw.version !== LEGACY_STATE_VERSION) return null;
  if (!isRecord(recordsField)) return null;
  const machines = parseRecords(recordsField);
  if (machines === null) return null;

  return {
    version: STATE_VERSION,
    fleetId: raw.fleetId,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
    machines,
  };
}

/** Read one state file path. Never throws; a bad file becomes an empty state plus a warning. */
// fallow-ignore-next-line complexity
export async function readFleetStateFile(path: string): Promise<FleetStateRead> {
  let content: string;
  try {
    content = await fs.readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { state: emptyState() };
    }
    return {
      state: emptyState(),
      warning: `Cannot read the fleet state file: ${(error as Error).message}`,
    };
  }

  try {
    const parsed = parseState(JSON.parse(content));
    if (parsed === null) {
      return { state: emptyState(), warning: 'The fleet state file has an invalid shape.' };
    }
    return { state: parsed };
  } catch {
    return { state: emptyState(), warning: 'The fleet state file is not valid JSON.' };
  }
}

/** Read the fleet state for one scope. Never throws. */
export async function readFleetState(
  homeDir?: string,
  convexUrl?: string
): Promise<FleetStateRead> {
  return readFleetStateFile(statePath(homeDir, convexUrl));
}

/** Serialize read-modify-write operations per state file. */
const writeChains = new Map<string, Promise<unknown>>();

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

/** Write the fleet state atomically with owner-only mode. */
// fallow-ignore-next-line unused-export
export async function writeFleetState(
  state: FleetState,
  homeDir?: string,
  convexUrl?: string
): Promise<void> {
  await ensureFleetDir(homeDir, convexUrl);
  const path = statePath(homeDir, convexUrl);
  const temp = `${path}.tmp.${process.pid}`;
  const payload: FleetState = { ...state, updatedAt: new Date().toISOString() };
  await fs.writeFile(temp, `${JSON.stringify(payload, null, 2)}\n`, { mode: FILE_MODE });
  await fs.rename(temp, path);
  await fs.chmod(path, FILE_MODE);
}

/** Read, transform and write the fleet state under the per-file write lock. */
export async function updateFleetState(
  fn: (state: FleetState) => FleetState,
  homeDir?: string,
  convexUrl?: string
): Promise<FleetState> {
  return serialize(statePath(homeDir, convexUrl), async () => {
    const { state } = await readFleetState(homeDir, convexUrl);
    const next = fn(state);
    await writeFleetState(next, homeDir, convexUrl);
    return next;
  });
}

/**
 * Ensure a stable fleet id exists on disk before a machine is created.
 * Minting in memory and writing later would give two parallel creates
 * different ids, so the id is persisted first.
 */
export async function ensureFleetId(homeDir?: string, convexUrl?: string): Promise<string> {
  return serialize(statePath(homeDir, convexUrl), async () => {
    const { state } = await readFleetState(homeDir, convexUrl);
    await writeFleetState(state, homeDir, convexUrl);
    return state.fleetId;
  });
}
