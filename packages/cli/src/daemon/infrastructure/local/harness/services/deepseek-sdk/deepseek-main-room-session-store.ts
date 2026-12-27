// fallow-ignore-file unused-file code-duplication complexity
/**
 * DeepSeek Harness main-room session record store.
 *
 * Each `(chatroomId, role, workingDir)` context keeps one last-session record
 * under `$DSH_HOME/main-room/sessions/<key>.json`. The key is the sha256 hex of
 * the JSON context with a lowercase role. Writes are atomic (temp file plus
 * rename) at mode `0600`; a missing, unreadable, corrupt, or invalid record
 * reads as `undefined`.
 */

import { createHash, randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { join } from 'node:path';

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const MAIN_ROOM_DIR = 'main-room';
const SESSIONS_DIR = 'sessions';

export interface DeepseekMainRoomSessionRecord {
  readonly sessionId: string;
  readonly provider: string;
  readonly model: string;
  readonly reasoningEffort?: string | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function sessionsDirPath(dshHome: string): string {
  return join(dshHome, MAIN_ROOM_DIR, SESSIONS_DIR);
}

function sessionRecordPath(dshHome: string, key: string): string {
  return join(sessionsDirPath(dshHome), `${key}.json`);
}

/** Stable hash key for one chatroom, role (case-insensitive), and working directory. */
export function deepseekMainRoomSessionKey(input: {
  chatroomId: string;
  role: string;
  workingDir: string;
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        chatroomId: input.chatroomId,
        role: input.role.toLowerCase(),
        workingDir: input.workingDir,
      })
    )
    .digest('hex');
}

const REQUIRED_STRING_FIELDS = ['sessionId', 'provider', 'model'] as const;

type RequiredStringField = (typeof REQUIRED_STRING_FIELDS)[number];

function readRequiredFields(
  value: Record<string, unknown>
): Record<RequiredStringField, string> | undefined {
  const fields: Partial<Record<RequiredStringField, string>> = {};
  for (const field of REQUIRED_STRING_FIELDS) {
    const fieldValue = value[field];
    if (!isNonEmptyString(fieldValue)) return undefined;
    fields[field] = fieldValue;
  }
  return fields as Record<RequiredStringField, string>;
}

function parseRecord(value: unknown): DeepseekMainRoomSessionRecord | undefined {
  if (!isRecord(value)) return undefined;
  const fields = readRequiredFields(value);
  if (!fields) return undefined;
  const { reasoningEffort } = value;
  if (reasoningEffort === undefined) return fields;
  if (!isNonEmptyString(reasoningEffort)) return undefined;
  return { ...fields, reasoningEffort };
}

/** Read one record. Returns `undefined` for a missing, unreadable, corrupt, or invalid record. */
export async function readDeepseekMainRoomSession(
  dshHome: string,
  key: string
): Promise<DeepseekMainRoomSessionRecord | undefined> {
  let raw: string;
  try {
    raw = await fs.readFile(sessionRecordPath(dshHome, key), 'utf8');
  } catch {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  return parseRecord(parsed);
}

/** Write one record atomically with owner-only modes. */
export async function writeDeepseekMainRoomSession(
  dshHome: string,
  key: string,
  record: DeepseekMainRoomSessionRecord
): Promise<void> {
  const dir = sessionsDirPath(dshHome);
  await fs.mkdir(dir, { recursive: true, mode: DIR_MODE });
  await fs.chmod(dir, DIR_MODE);

  const path = sessionRecordPath(dshHome, key);
  const temp = `${path}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
  const text = JSON.stringify({
    sessionId: record.sessionId,
    provider: record.provider,
    model: record.model,
    ...(record.reasoningEffort === undefined ? {} : { reasoningEffort: record.reasoningEffort }),
  });
  try {
    await fs.writeFile(temp, text, { mode: FILE_MODE });
    await fs.rename(temp, path);
    // writeFile's mode only applies on create; tighten an existing file too.
    await fs.chmod(path, FILE_MODE);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}
