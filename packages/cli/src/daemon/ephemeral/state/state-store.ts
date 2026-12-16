/**
 * Workspace-host state file.
 *
 * The state file is versioned JSON at `~/.chatroom/fleets/<urlHash>/state.json`
 * and holds one stable host id. A legacy file's `fleetId` is read as that id,
 * so an upgraded host keeps its presence identity. Writes are atomic (temp file
 * then rename) and serialized per file.
 *
 * A missing or corrupt file is not fatal. The reader starts from a fresh host
 * id and returns a warning.
 */

import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';

import { FILE_MODE, ensureFleetDir, statePath } from '../paths.js';

const STATE_VERSION = '2';

export interface HostState {
  version: '2';
  /** Stable host id. Stored as `hostId`; legacy files carry `fleetId`. */
  hostId: string;
  updatedAt: string;
}

export interface HostStateRead {
  state: HostState;
  warning?: string;
}

function emptyState(hostId: string = randomUUID()): HostState {
  return { version: STATE_VERSION, hostId, updatedAt: new Date().toISOString() };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// fallow-ignore-next-line complexity
function parseState(raw: unknown): HostState | null {
  if (!isRecord(raw)) return null;
  const hostId = typeof raw['hostId'] === 'string' ? raw['hostId'] : raw['fleetId'];
  if (typeof hostId !== 'string' || hostId.length === 0) return null;
  if (raw['version'] !== STATE_VERSION && raw['version'] !== '1') return null;
  return {
    version: STATE_VERSION,
    hostId,
    updatedAt: typeof raw['updatedAt'] === 'string' ? raw['updatedAt'] : new Date().toISOString(),
  };
}

/** Read one state file path. Never throws; a bad file becomes an empty state plus a warning. */
// fallow-ignore-next-line complexity
async function readHostStateFile(path: string): Promise<HostStateRead> {
  let content: string;
  try {
    content = await fs.readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { state: emptyState() };
    }
    return {
      state: emptyState(),
      warning: `Cannot read the host state file: ${(error as Error).message}`,
    };
  }

  try {
    const parsed = parseState(JSON.parse(content));
    if (parsed === null) {
      return { state: emptyState(), warning: 'The host state file has an invalid shape.' };
    }
    return { state: parsed };
  } catch {
    return { state: emptyState(), warning: 'The host state file is not valid JSON.' };
  }
}

/** Read the host state for one scope. Never throws. */
// fallow-ignore-next-line unused-export
export async function readHostState(homeDir?: string, convexUrl?: string): Promise<HostStateRead> {
  return readHostStateFile(statePath(homeDir, convexUrl));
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

/** Write the host state atomically with owner-only mode. */
// fallow-ignore-next-line unused-export
export async function writeHostState(
  state: HostState,
  homeDir?: string,
  convexUrl?: string
): Promise<void> {
  await ensureFleetDir(homeDir, convexUrl);
  const path = statePath(homeDir, convexUrl);
  const temp = `${path}.tmp.${process.pid}`;
  const payload: HostState = { ...state, updatedAt: new Date().toISOString() };
  await fs.writeFile(temp, `${JSON.stringify(payload, null, 2)}\n`, { mode: FILE_MODE });
  await fs.rename(temp, path);
  await fs.chmod(path, FILE_MODE);
}

/** Ensure a stable host id exists on disk and return it. */
export async function ensureHostId(homeDir?: string, convexUrl?: string): Promise<string> {
  return serialize(statePath(homeDir, convexUrl), async () => {
    const { state } = await readHostState(homeDir, convexUrl);
    await writeHostState(state, homeDir, convexUrl);
    return state.hostId;
  });
}
