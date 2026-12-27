// fallow-ignore-file unused-file
/**
 * DeepSeek Harness main-room session record store.
 *
 * Each `(chatroomId, role, workingDir)` context keeps one last-session record
 * under `$DSH_HOME/main-room/sessions/<key>.json`. The key is the sha256 hex of
 * the JSON context with a lowercase role. Writes are atomic (temp file plus
 * rename) at mode `0600`; a missing, unreadable, corrupt, or invalid record
 * reads as `undefined`.
 */

import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { join } from 'node:path';

import { z } from 'zod';

import { writeFileAtomic } from './deepseek-atomic-write.js';

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const MAIN_ROOM_DIR = 'main-room';
const SESSIONS_DIR = 'sessions';

const sessionRecordSchema = z.object({
  sessionId: z.string().min(1),
  provider: z.string().min(1),
  model: z.string().min(1),
  reasoningEffort: z.string().min(1).optional(),
});

/** The last main-room session started for one chatroom, role, and working directory. */
export type DeepseekMainRoomSessionRecord = Readonly<z.infer<typeof sessionRecordSchema>>;

/** A sha256 hex file stem. Only `deepseekMainRoomSessionKey` makes one. */
export type DeepseekMainRoomSessionKey = string & {
  readonly __brand: 'DeepseekMainRoomSessionKey';
};

function sessionsDirPath(dshHome: string): string {
  return join(dshHome, MAIN_ROOM_DIR, SESSIONS_DIR);
}

function sessionRecordPath(dshHome: string, key: DeepseekMainRoomSessionKey): string {
  return join(sessionsDirPath(dshHome), `${key}.json`);
}

/** Stable hash key for one chatroom, role (case-insensitive), and working directory. */
export function deepseekMainRoomSessionKey(input: {
  chatroomId: string;
  role: string;
  workingDir: string;
}): DeepseekMainRoomSessionKey {
  const digest = createHash('sha256')
    .update(
      JSON.stringify({
        chatroomId: input.chatroomId,
        role: input.role.toLowerCase(),
        workingDir: input.workingDir,
      })
    )
    .digest('hex');
  // The key is a sha256 hex digest, so it is a safe single path segment.
  return digest as DeepseekMainRoomSessionKey;
}

/** Read one record. Returns `undefined` for a missing, unreadable, corrupt, or invalid record. */
export async function readDeepseekMainRoomSession(
  dshHome: string,
  key: DeepseekMainRoomSessionKey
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
  const record = sessionRecordSchema.safeParse(parsed);
  return record.success ? record.data : undefined;
}

/** Write one record atomically with owner-only modes. */
export async function writeDeepseekMainRoomSession(
  dshHome: string,
  key: DeepseekMainRoomSessionKey,
  record: DeepseekMainRoomSessionRecord
): Promise<void> {
  const dir = sessionsDirPath(dshHome);
  await fs.mkdir(dir, { recursive: true, mode: DIR_MODE });
  await fs.chmod(dir, DIR_MODE);

  const path = sessionRecordPath(dshHome, key);
  const text = JSON.stringify({
    sessionId: record.sessionId,
    provider: record.provider,
    model: record.model,
    ...(record.reasoningEffort === undefined ? {} : { reasoningEffort: record.reasoningEffort }),
  });
  await writeFileAtomic(path, text, FILE_MODE);
}
