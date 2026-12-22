/**
 * Daemon State Storage
 *
 * Manages per-machine daemon runtime state in a dedicated file, separate from
 * the static machine configuration in machine.json.
 *
 * State files are stored at:
 *   ~/.chatroom/machines/state/<machine-id>.json
 *
 * This separation prevents write contention when a single machine works with
 * multiple backends. The machine.json file holds static config (identity, tools,
 * agent context), while this module handles volatile runtime state (spawned PIDs).
 *
 * File layout:
 * {
 *   "version": "1",
 *   "machineId": "uuid",
 *   "updatedAt": "ISO string",
 *   "agents": {
 *     "<chatroomId>/<role>/<encoded-workingDir>": {
 *       "pid": 12345,
 *       "harness": "opencode-sdk",
 *       "startedAt": "ISO string"
 *     }
 *   }
 * }
 */

import * as fs from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { isAgentHarness } from '@workspace/backend/src/domain/entities/agent.js';

import type { AgentHarness } from './types.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const CHATROOM_DIR = join(homedir(), '.chatroom');
const STATE_DIR = join(CHATROOM_DIR, 'machines', 'state');
const STATE_VERSION = '1';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Runtime info for a single spawned agent */
export interface DaemonAgentEntry {
  /** OS process ID */
  pid: number;
  /** Which agent harness spawned it */
  harness: AgentHarness;
  /** When the agent was started (ISO string) */
  startedAt: string;
  /** Workspace path used to scope command routing after daemon recovery. */
  workingDir?: string;
}

/** On-disk shape of a per-machine state file */
export interface DaemonStateFile {
  /** Schema version for forward-compat migrations */
  version: string;
  /** Machine UUID (matches machineId in machine.json) */
  machineId: string;
  /** Last time this file was written (ISO string) */
  updatedAt: string;
  /** Spawned agents keyed by a legacy role key or a workspace-qualified key. */
  agents: Record<string, DaemonAgentEntry>;
  /**
   * Last processed event stream event ID (string form of Convex `_id`).
   * Persisted so the daemon resumes from the correct cursor after restart.
   */
  lastSeenEventId?: string | undefined;
}

/**
 * Read strictness for persisted agent state.
 *
 * - `best-effort` (default): a missing, unreadable or corrupt file is treated as
 *   empty state. Ordinary daemon maintenance keeps its historical behaviour.
 * - `strict`: only ENOENT means empty state. Any other I/O failure, malformed
 *   JSON, invalid shape, wrong machine, unsupported version or malformed entry
 *   throws. A marked team-switch stop uses this so an uncertain read can never
 *   be mistaken for a completed stop.
 */
export type AgentStateReadOptions = {
  failureMode?: 'best-effort' | 'strict';
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Prefix shared by every agent key stored for one chatroom. */
function chatroomKeyPrefix(chatroomId: string): string {
  return `${chatroomId}/`;
}

/** Build the composite key used in the agents map */
function agentKey(chatroomId: string, role: string, workingDir?: string): string {
  const prefix = chatroomKeyPrefix(chatroomId);
  return workingDir ? `${prefix}${role}/${encodeURIComponent(workingDir)}` : `${prefix}${role}`;
}

/** Normalize a stored/decoded workspace suffix for equality checks. */
function normalizeSuffix(value: string): string {
  return value.trim().replace(/[/\\]+$/, '');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function strictStateError(message: string, cause?: unknown): Error {
  const error = new Error(`Invalid daemon state: ${message}`);
  if (cause !== undefined) (error as Error & { cause?: unknown }).cause = cause;
  return error;
}

/**
 * Validate one manifest entry and its key. A workspace-qualified key must agree
 * with any separately stored `workingDir` after normalization. A legacy
 * `room/role` key is accepted with or without a stored directory.
 */
// fallow-ignore-next-line complexity
function validateEntry(
  key: string,
  rawEntry: unknown
): { chatroomId: string; role: string; entry: DaemonAgentEntry; workingDir?: string } {
  if (!isRecord(rawEntry)) throw strictStateError(`entry for key "${key}" is not an object`);
  const { pid, harness, startedAt, workingDir } = rawEntry;
  if (!isPositiveSafeInteger(pid)) throw strictStateError(`entry "${key}" has an invalid pid`);
  if (!isAgentHarness(harness)) throw strictStateError(`entry "${key}" has an unsupported harness`);
  if (typeof startedAt !== 'string')
    throw strictStateError(`entry "${key}" has an invalid startedAt`);
  if (workingDir !== undefined && typeof workingDir !== 'string')
    throw strictStateError(`entry "${key}" has an invalid workingDir`);

  const parts = key.split('/');
  if (parts.length < 2) throw strictStateError(`malformed key "${key}"`);
  const [chatroomId, role] = parts;
  if (!chatroomId || !role) throw strictStateError(`malformed key "${key}"`);

  const entry: DaemonAgentEntry = {
    pid,
    harness,
    startedAt,
    ...(workingDir === undefined ? {} : { workingDir }),
  };
  if (parts.length === 2) return { chatroomId, role, entry };

  let decoded: string;
  try {
    decoded = decodeURIComponent(parts.slice(2).join('/'));
  } catch (error) {
    throw strictStateError(`malformed workspace suffix in "${key}"`, error);
  }
  if (!decoded) throw strictStateError(`malformed workspace suffix in "${key}"`);
  if (workingDir !== undefined && normalizeSuffix(decoded) !== normalizeSuffix(workingDir))
    throw strictStateError(`workspace suffix disagrees with stored directory in "${key}"`);

  return { chatroomId, role, entry: { ...entry, workingDir: decoded } };
}

/** Validate a decoded strict manifest end to end, before any room filtering. */
// fallow-ignore-next-line complexity
function validateManifest(machineId: string, parsed: unknown): DaemonStateFile {
  if (!isRecord(parsed)) throw strictStateError('root is not an object');
  if (parsed.version !== STATE_VERSION)
    throw strictStateError(`unsupported version ${String(parsed.version)}`);
  if (parsed.machineId !== machineId) throw strictStateError('machine id mismatch');
  if (typeof parsed.updatedAt !== 'string') throw strictStateError('invalid updatedAt');
  if (!isRecord(parsed.agents)) throw strictStateError('agents is not an object');
  if (parsed.lastSeenEventId !== undefined && typeof parsed.lastSeenEventId !== 'string')
    throw strictStateError('invalid lastSeenEventId');

  const agents: Record<string, DaemonAgentEntry> = {};
  for (const [key, rawEntry] of Object.entries(parsed.agents)) {
    agents[key] = validateEntry(key, rawEntry).entry;
  }
  return {
    version: parsed.version,
    machineId,
    updatedAt: parsed.updatedAt,
    agents,
    ...(parsed.lastSeenEventId === undefined ? {} : { lastSeenEventId: parsed.lastSeenEventId }),
  };
}

function isFailureModeStrict(options: AgentStateReadOptions | undefined): boolean {
  return options?.failureMode === 'strict';
}

/** Ensure the state directory tree exists */
async function ensureStateDir(): Promise<void> {
  await fs.mkdir(STATE_DIR, { recursive: true, mode: 0o700 });
}

/** Path to the state file for a given machine */
function stateFilePath(machineId: string): string {
  return join(STATE_DIR, `${machineId}.json`);
}

// ---------------------------------------------------------------------------
// Read / Write
// ---------------------------------------------------------------------------

/**
 * Load the daemon state file for a machine.
 *
 * In `best-effort` mode a missing or corrupt file is `null`. In `strict` mode
 * ENOENT is the only empty-state result; every other failure throws.
 */
// fallow-ignore-next-line complexity
export async function loadDaemonState(
  machineId: string,
  options?: AgentStateReadOptions
): Promise<DaemonStateFile | null> {
  const filePath = stateFilePath(machineId);
  const strict = isFailureModeStrict(options);

  let content: string;
  try {
    content = await fs.readFile(filePath, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    if (strict) throw strictStateError('read failed', error);
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (error) {
    if (strict) throw strictStateError('malformed JSON', error);
    return null;
  }

  if (!strict) return parsed as DaemonStateFile;
  return validateManifest(machineId, parsed);
}

/**
 * Save the daemon state file using atomic write (write-to-tmp then rename).
 */
async function saveDaemonState(state: DaemonStateFile): Promise<void> {
  await ensureStateDir();
  const filePath = stateFilePath(state.machineId);
  const tempPath = `${filePath}.tmp`;
  const content = JSON.stringify(state, null, 2);

  // SECURITY: 0o600 restricts file access to owner only.
  await fs.writeFile(tempPath, content, { mode: 0o600 });

  // Atomic rename — safe against crashes mid-write.
  await fs.rename(tempPath, filePath);
}

/**
 * Serialize read-modify-write operations per machine. Without this a PID write
 * and a cursor write can both read the same manifest and clobber each other.
 */
const machineWriteChains = new Map<string, Promise<unknown>>();

function serializeMachineWrite<T>(machineId: string, operation: () => Promise<T>): Promise<T> {
  const previous = machineWriteChains.get(machineId) ?? Promise.resolve();
  const next = previous.then(operation, operation);
  machineWriteChains.set(machineId, next);
  void next
    .finally(() => {
      if (machineWriteChains.get(machineId) === next) machineWriteChains.delete(machineId);
    })
    // The caller observes the rejection; this branch only cleans the chain map.
    .catch(() => undefined);
  return next;
}

/**
 * Load or create a fresh state file for the given machine. Mutations must use
 * the strict decoder so uncertain state is never replaced by an empty file.
 */
async function loadStrictOrCreate(machineId: string): Promise<DaemonStateFile> {
  return (
    (await loadDaemonState(machineId, { failureMode: 'strict' })) ?? {
      version: STATE_VERSION,
      machineId,
      updatedAt: new Date().toISOString(),
      agents: {},
    }
  );
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Record a spawned agent PID in the daemon state file.
 *
 * Called after a successful agent start so the daemon can recover it on restart.
 */
export async function persistAgentPid(
  machineId: string,
  chatroomId: string,
  role: string,
  pid: number,
  harness: AgentHarness,
  workingDir?: string
): Promise<void> {
  await serializeMachineWrite(machineId, async () => {
    const state = await loadStrictOrCreate(machineId);

    state.agents[agentKey(chatroomId, role, workingDir)] = {
      pid,
      harness,
      startedAt: new Date().toISOString(),
      ...(workingDir ? { workingDir } : {}),
    };
    state.updatedAt = new Date().toISOString();

    await saveDaemonState(state);
  });
}

/**
 * Remove a spawned agent entry from the daemon state file.
 *
 * Called after a successful agent stop or when a stale PID is detected.
 */
// fallow-ignore-next-line complexity
export async function clearAgentPid(
  machineId: string,
  chatroomId: string,
  role: string,
  workingDir?: string
): Promise<void> {
  await serializeMachineWrite(
    machineId,
    // fallow-ignore-next-line complexity
    async () => {
      const state = await loadDaemonState(machineId, { failureMode: 'strict' });
      if (!state) return;

      const key = agentKey(chatroomId, role, workingDir);
      if (!(key in state.agents)) {
        if (workingDir === undefined) return;
        const legacyKey = agentKey(chatroomId, role);
        const legacy = state.agents[legacyKey];
        if (!legacy || legacy.workingDir !== workingDir) return;
        delete state.agents[legacyKey];
      } else {
        delete state.agents[key];
      }

      state.updatedAt = new Date().toISOString();

      await saveDaemonState(state);
    }
  );
}

/**
 * Remove every persisted agent entry for one chatroom.
 *
 * Called after a room-wide stop succeeds. Entries for other chatrooms stay.
 */
export async function clearChatroomAgentPids(machineId: string, chatroomId: string): Promise<void> {
  await serializeMachineWrite(machineId, async () => {
    const state = await loadDaemonState(machineId, { failureMode: 'strict' });
    if (!state) return;

    const prefix = chatroomKeyPrefix(chatroomId);
    const keys = Object.keys(state.agents).filter((key) => key.startsWith(prefix));
    if (keys.length === 0) return;

    for (const key of keys) delete state.agents[key];
    state.updatedAt = new Date().toISOString();
    await saveDaemonState(state);
  });
}

/**
 * List all agent entries from the daemon state file.
 *
 * Returns an array of { chatroomId, role, entry } for iteration during
 * recovery. Returns an empty array when no state file exists.
 */
// fallow-ignore-next-line complexity
export async function listAgentEntries(
  machineId: string,
  options?: AgentStateReadOptions
): Promise<{ chatroomId: string; role: string; entry: DaemonAgentEntry }[]> {
  const state = await loadDaemonState(machineId, options);
  if (!state) return [];

  // Strict mode validated the whole manifest (including every key) before this
  // point. Best-effort mode keeps skipping malformed keys.
  const strict = isFailureModeStrict(options);
  const results: { chatroomId: string; role: string; entry: DaemonAgentEntry }[] = [];

  for (const [key, entry] of Object.entries(state.agents)) {
    if (strict) {
      const validated = validateEntry(key, entry);
      results.push({
        chatroomId: validated.chatroomId,
        role: validated.role,
        entry: validated.entry,
      });
      continue;
    }

    const parts = key.split('/');
    if (parts.length < 2) continue; // Malformed key — skip

    const chatroomId = parts[0];
    const role = parts[1];
    if (parts.length === 2) {
      results.push({ chatroomId, role, entry });
      continue;
    }
    try {
      results.push({
        chatroomId,
        role,
        entry: { ...entry, workingDir: decodeURIComponent(parts.slice(2).join('/')) },
      });
    } catch {
      // Malformed workspace key — skip rather than treating it as legacy state.
    }
  }

  return results;
}

/**
 * Persist the event stream cursor (last processed event ID) to daemon state.
 *
 * Best-effort: if the write fails, logs a warning but does not throw.
 * Call this after each processed batch of stream events to survive daemon restarts.
 */
export async function persistEventCursor(
  machineId: string,
  lastSeenEventId: string
): Promise<void> {
  try {
    await serializeMachineWrite(machineId, async () => {
      const state = await loadStrictOrCreate(machineId);
      state.lastSeenEventId = lastSeenEventId;
      state.updatedAt = new Date().toISOString();
      await saveDaemonState(state);
    });
  } catch (err) {
    // Best-effort at the caller boundary: log and continue — never block
    // command processing. The strict read still prevents a corrupt manifest
    // from being replaced with an empty file.
    console.warn(`⚠️  Failed to persist event cursor: ${(err as Error).message}`);
  }
}

/**
 * Load the event stream cursor from persisted daemon state.
 *
 * Returns the last seen event ID string if present, or null if none is stored.
 * Called at daemon startup to resume the stream from the correct position.
 */
export async function loadEventCursor(machineId: string): Promise<string | null> {
  const state = await loadDaemonState(machineId);
  return state?.lastSeenEventId ?? null;
}
