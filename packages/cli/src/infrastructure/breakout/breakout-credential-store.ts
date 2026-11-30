/**
 * Breakout credential store.
 *
 * ~/.chatroom/breakout/credentials.json (dir 0700, file 0600):
 *   { version: 2, entries: { [convexUrl]: { anthropic?: ..., opencode?: ... } } }
 *
 * A legacy ~/.chatroom/breakout/claude-credential.json (version 1) is still read
 * for the anthropic provider when the v2 store has no anthropic entry. It is
 * never written or deleted, so a downgraded CLI keeps working.
 *
 * The secret never leaves this machine: the backend receives only
 * `{ provider, configured, kind }`. Writes are atomic (unique temp file + rename).
 */

import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import {
  BREAKOUT_CREDENTIAL_KINDS,
  BREAKOUT_PROVIDERS,
  type BreakoutCredentialKind,
  type BreakoutProvider,
} from '@workspace/backend/src/domain/entities/breakout-room.js';

export { BREAKOUT_PROVIDERS };
export type { BreakoutCredentialKind, BreakoutProvider };

export interface BreakoutCredential {
  kind: BreakoutCredentialKind;
  secret: string;
  updatedAt: number;
}

export type BreakoutCredentials = Partial<Record<BreakoutProvider, BreakoutCredential>>;

interface StoreV2 {
  version: 2;
  entries: Record<string, BreakoutCredentials>;
}

const STORE_VERSION = 2;
/** The legacy claude-credential.json format. Read-only: never written, deleted or migrated. */
const LEGACY_STORE_VERSION = 1;

function getBreakoutCredentialDir(): string {
  return join(homedir(), '.chatroom', 'breakout');
}

function getStorePath(): string {
  return join(getBreakoutCredentialDir(), 'credentials.json');
}

function getLegacyPath(): string {
  return join(getBreakoutCredentialDir(), 'claude-credential.json');
}

function isKind(value: unknown): value is BreakoutCredentialKind {
  return (
    typeof value === 'string' && (BREAKOUT_CREDENTIAL_KINDS as readonly string[]).includes(value)
  );
}

/** Credentials are only usable with a known kind and a non-empty secret. */
function isUsableCredential(value: unknown): value is BreakoutCredential {
  const entry = value as Partial<BreakoutCredential> | null | undefined;
  return (
    entry != null &&
    isKind(entry.kind) &&
    typeof entry.secret === 'string' &&
    entry.secret.length > 0
  );
}

/** Keeps only known providers with a usable credential; anything else is dropped. */
function sanitizeCredentials(value: unknown): BreakoutCredentials {
  const raw = (value ?? {}) as Record<string, unknown>;
  const credentials: BreakoutCredentials = {};
  for (const provider of BREAKOUT_PROVIDERS) {
    const entry = raw[provider];
    if (isUsableCredential(entry)) credentials[provider] = entry;
  }
  return credentials;
}

/** True when a parsed JSON document is an object-shaped store of the given version. */
function isStoreOfVersion(
  parsed: unknown,
  version: number
): parsed is { entries: Record<string, unknown> } {
  const candidate = parsed as Partial<{ version: unknown; entries: unknown }> | null;
  return (
    candidate !== null &&
    candidate.version === version &&
    typeof candidate.entries === 'object' &&
    candidate.entries !== null
  );
}

/**
 * Reads and parses one JSON file. Undefined when the file is absent or unreadable;
 * a corrupt or unreadable file warns, and a missing file stays silent.
 */
async function readJsonFile(path: string, label: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.readFile(path, 'utf8')) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn(`⚠️  Failed to read ${label}: ${(error as Error).message}`);
    }
    return undefined;
  }
}

async function readStoreFile(): Promise<StoreV2> {
  const empty: StoreV2 = { version: STORE_VERSION, entries: {} };
  const parsed = await readJsonFile(getStorePath(), 'breakout credentials');
  if (parsed === undefined) return empty;
  if (!isStoreOfVersion(parsed, STORE_VERSION)) {
    console.warn('⚠️  Ignoring an unrecognised breakout credential file.');
    return empty;
  }
  return {
    version: STORE_VERSION,
    entries: parsed.entries as Record<string, BreakoutCredentials>,
  };
}

/** Reads the legacy v1 token for one Convex URL; null when absent, unusable or unreadable. */
async function readLegacyCredential(convexUrl: string): Promise<BreakoutCredential | null> {
  const parsed = await readJsonFile(getLegacyPath(), 'the legacy Claude credential');
  if (parsed === undefined) return null;
  if (!isStoreOfVersion(parsed, LEGACY_STORE_VERSION)) {
    console.warn('⚠️  Ignoring an unrecognised legacy Claude credential file.');
    return null;
  }
  const entry = parsed.entries[convexUrl];
  return isUsableCredential(entry) ? entry : null;
}

async function writeStoreFile(file: StoreV2): Promise<void> {
  const dir = getBreakoutCredentialDir();
  // SECURITY: 0o700 restricts the directory to the owner.
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const path = getStorePath();
  const tempPath = `${path}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
  // SECURITY: 0o600 restricts the file to the owner; it holds a bearer secret.
  await fs.writeFile(tempPath, JSON.stringify(file, null, 2), { mode: 0o600 });
  try {
    await fs.rename(tempPath, path);
  } catch (error) {
    await fs.unlink(tempPath).catch(() => undefined);
    throw error;
  }
}

/**
 * Reads every provider credential for one Convex URL. v2 first; when it has no
 * usable anthropic entry, the legacy v1 Claude token fills anthropic only.
 */
export async function readBreakoutCredentials(convexUrl: string): Promise<BreakoutCredentials> {
  const file = await readStoreFile();
  const credentials = sanitizeCredentials(file.entries[convexUrl]);
  if (credentials.anthropic) return credentials;
  const legacy = await readLegacyCredential(convexUrl);
  return legacy ? { ...credentials, anthropic: legacy } : credentials;
}

/** Reads one provider's credential; null when absent or unusable. */
export async function readBreakoutCredential(
  convexUrl: string,
  provider: BreakoutProvider
): Promise<BreakoutCredential | null> {
  return (await readBreakoutCredentials(convexUrl))[provider] ?? null;
}

/** Stores one provider's credential, keeping every other URL and provider. */
export async function writeBreakoutCredential(
  convexUrl: string,
  provider: BreakoutProvider,
  credential: { kind: BreakoutCredentialKind; secret: string }
): Promise<void> {
  const file = await readStoreFile();
  file.entries[convexUrl] = {
    ...sanitizeCredentials(file.entries[convexUrl]),
    [provider]: { ...credential, updatedAt: Date.now() },
  };
  await writeStoreFile(file);
}

/** Removes one provider's v2 credential. Returns false when none was stored. */
export async function removeBreakoutCredential(
  convexUrl: string,
  provider: BreakoutProvider
): Promise<boolean> {
  const file = await readStoreFile();
  const credentials = sanitizeCredentials(file.entries[convexUrl]);
  if (!credentials[provider]) return false;
  delete credentials[provider];
  if (Object.keys(credentials).length === 0) delete file.entries[convexUrl];
  else file.entries[convexUrl] = credentials;
  await writeStoreFile(file);
  return true;
}
