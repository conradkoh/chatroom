/**
 * Claude credential store for breakout containers.
 *
 * ~/.chatroom/breakout/claude-credential.json (dir 0700, file 0600):
 *   { version: 1, entries: { [convexUrl]: { kind, secret, updatedAt } } }
 *
 * The secret never leaves this machine: the backend receives only
 * `{ configured, kind }`. Writes are atomic (unique temp file + rename).
 */

import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const BREAKOUT_CREDENTIAL_KINDS = ['oauth_token', 'api_key'] as const;
export type BreakoutCredentialKind = (typeof BREAKOUT_CREDENTIAL_KINDS)[number];

export interface BreakoutCredential {
  kind: BreakoutCredentialKind;
  secret: string;
  updatedAt: number;
}

interface BreakoutCredentialFile {
  version: 1;
  entries: Record<string, BreakoutCredential>;
}

const STORE_VERSION = 1;

function getBreakoutCredentialDir(): string {
  return join(homedir(), '.chatroom', 'breakout');
}

function getBreakoutCredentialPath(): string {
  return join(getBreakoutCredentialDir(), 'claude-credential.json');
}

function isKind(value: unknown): value is BreakoutCredentialKind {
  return (
    typeof value === 'string' && (BREAKOUT_CREDENTIAL_KINDS as readonly string[]).includes(value)
  );
}

function isStoreFile(
  parsed: Partial<BreakoutCredentialFile> | null
): parsed is BreakoutCredentialFile {
  return (
    parsed !== null &&
    parsed.version === STORE_VERSION &&
    typeof parsed.entries === 'object' &&
    parsed.entries !== null
  );
}

function isUsableCredential(entry: BreakoutCredential | undefined): entry is BreakoutCredential {
  return (
    entry !== undefined &&
    isKind(entry.kind) &&
    typeof entry.secret === 'string' &&
    entry.secret.length > 0
  );
}

async function readStoreFile(): Promise<BreakoutCredentialFile> {
  const empty: BreakoutCredentialFile = { version: STORE_VERSION, entries: {} };
  try {
    const raw = await fs.readFile(getBreakoutCredentialPath(), 'utf8');
    const parsed = JSON.parse(raw) as Partial<BreakoutCredentialFile> | null;
    if (!isStoreFile(parsed)) {
      console.warn('⚠️  Ignoring an unrecognised breakout credential file.');
      return empty;
    }
    return { version: STORE_VERSION, entries: parsed.entries };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return empty;
    console.warn(`⚠️  Failed to read breakout credentials: ${(error as Error).message}`);
    return empty;
  }
}

async function writeStoreFile(file: BreakoutCredentialFile): Promise<void> {
  const dir = getBreakoutCredentialDir();
  // SECURITY: 0o700 restricts the directory to the owner.
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const path = getBreakoutCredentialPath();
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

/** Reads the credential stored for one Convex URL; null when absent or unusable. */
export async function readBreakoutCredential(
  convexUrl: string
): Promise<BreakoutCredential | null> {
  const file = await readStoreFile();
  if (!Object.hasOwn(file.entries, convexUrl)) return null;
  const entry = file.entries[convexUrl];
  return isUsableCredential(entry) ? entry : null;
}

/** Stores the credential for one Convex URL, keeping other URLs' entries. */
export async function writeBreakoutCredential(
  convexUrl: string,
  credential: { kind: BreakoutCredentialKind; secret: string }
): Promise<void> {
  const file = await readStoreFile();
  file.entries[convexUrl] = { ...credential, updatedAt: Date.now() };
  await writeStoreFile(file);
}

/** Removes the credential for one Convex URL. Returns false when none was stored. */
export async function removeBreakoutCredential(convexUrl: string): Promise<boolean> {
  const file = await readStoreFile();
  if (!Object.hasOwn(file.entries, convexUrl)) return false;
  delete file.entries[convexUrl];
  await writeStoreFile(file);
  return true;
}
