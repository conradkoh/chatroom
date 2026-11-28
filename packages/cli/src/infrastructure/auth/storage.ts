/**
 * CLI Authentication Storage
 * Manages CLI session storage in ~/.chatroom/auth.jsonc
 *
 * Sessions are stored per Convex URL to support multiple environments.
 */

import * as fs from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';

import type { SessionId } from 'convex-helpers/server/sessions';

import { getSessionOverride } from './session-override.js';
import { getConvexUrl } from '../convex/client.js';

const CHATROOM_DIR = join(homedir(), '.chatroom');
const AUTH_FILE = 'auth.jsonc';

interface AuthData {
  // The CLI session ID (branded type for Convex API compatibility)
  sessionId: SessionId;
  // When the session was created
  createdAt: string;
  // The device name used during auth
  deviceName?: string | undefined;
  // The CLI version used during auth
  cliVersion?: string | undefined;
}

/**
 * Multi-environment auth storage structure.
 * Sessions are keyed by Convex URL.
 */
interface MultiEnvAuthData {
  // Version of the auth file format
  version: 2;
  // Sessions keyed by Convex URL
  sessions: {
    [convexUrl: string]: AuthData;
  };
}

/**
 * Legacy auth storage (version 1 or unversioned)
 */
interface LegacyAuthData extends AuthData {
  version?: never | undefined; // Legacy doesn't have version
}

/**
 * Ensure the chatroom config directory exists
 */
async function ensureConfigDir(): Promise<void> {
  await fs.mkdir(CHATROOM_DIR, { recursive: true, mode: 0o700 });
}

/**
 * Get the path to the auth file
 */
export function getAuthFilePath(): string {
  return join(CHATROOM_DIR, AUTH_FILE);
}

/**
 * Parse JSONC content (JSON with comments)
 */
function parseJsonc(content: string): unknown {
  const jsonContent = content
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n');
  return JSON.parse(jsonContent);
}

/**
 * Load the raw auth file data
 */
async function loadRawAuthData(): Promise<MultiEnvAuthData | LegacyAuthData | null> {
  const authPath = getAuthFilePath();

  try {
    const content = await fs.readFile(authPath, 'utf-8');
    return parseJsonc(content) as MultiEnvAuthData | LegacyAuthData;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }

    const err = error as Error;
    console.warn(`⚠️  Failed to read auth file at ${authPath}: ${err.message}`);
    console.warn(`   The CLI will re-authenticate on the next command.`);
    console.warn(`   If this is unexpected, check the file for corruption.`);
    return null;
  }
}

/**
 * Check if data is in new multi-environment format
 */
function isMultiEnvFormat(data: unknown): data is MultiEnvAuthData {
  return (
    typeof data === 'object' &&
    data !== null &&
    'version' in data &&
    (data as MultiEnvAuthData).version === 2
  );
}

// Production URL constant (used for legacy data migration)
const PRODUCTION_CONVEX_URL = 'https://chatroom-cloud.duskfare.com';

/**
 * Load the stored authentication data for the current environment
 */
export async function loadAuthData(): Promise<AuthData | null> {
  const rawData = await loadRawAuthData();
  if (!rawData) {
    return null;
  }

  const convexUrl = getConvexUrl();

  // Handle new multi-environment format
  if (isMultiEnvFormat(rawData)) {
    return rawData.sessions[convexUrl] ?? null;
  }

  // Handle legacy format - only return for production URL
  // Legacy data predates multi-env support and was always for production
  const legacyData = rawData as LegacyAuthData;
  if (legacyData.sessionId && convexUrl === PRODUCTION_CONVEX_URL) {
    return legacyData;
  }

  return null;
}

/**
 * Save authentication data for the current environment
 */
export async function saveAuthData(data: AuthData): Promise<void> {
  await ensureConfigDir();

  const authPath = getAuthFilePath();
  const convexUrl = getConvexUrl();

  // Load existing data or create new structure
  let multiEnvData: MultiEnvAuthData;
  const rawData = await loadRawAuthData();

  if (isMultiEnvFormat(rawData)) {
    // Use existing multi-env data
    multiEnvData = rawData;
  } else if (rawData && (rawData as LegacyAuthData).sessionId) {
    // Migrate legacy data - associate it with production URL
    const legacyData = rawData as LegacyAuthData;
    multiEnvData = {
      version: 2,
      sessions: {
        [PRODUCTION_CONVEX_URL]: {
          sessionId: legacyData.sessionId,
          createdAt: legacyData.createdAt,
          deviceName: legacyData.deviceName,
          cliVersion: legacyData.cliVersion,
        },
      },
    };
  } else {
    // Create new structure
    multiEnvData = {
      version: 2,
      sessions: {},
    };
  }

  // Update session for current environment
  multiEnvData.sessions[convexUrl] = data;

  // Write to file with pretty formatting
  const content = `// Chatroom CLI Authentication
// This file is auto-generated. Do not edit manually.
// Sessions are stored per Convex environment.
// To re-authenticate, run: chatroom auth login
// To logout, run: chatroom auth logout
${JSON.stringify(multiEnvData, null, 2)}
`;

  await fs.writeFile(authPath, content, { encoding: 'utf-8', mode: 0o600 });
}

/**
 * Clear authentication data for the current environment (logout)
 */
export async function clearAuthData(): Promise<boolean> {
  const authPath = getAuthFilePath();
  const convexUrl = getConvexUrl();

  const rawData = await loadRawAuthData();
  if (!rawData) {
    return false;
  }

  // Handle multi-env format
  if (isMultiEnvFormat(rawData)) {
    if (!rawData.sessions[convexUrl]) {
      return false;
    }
    delete rawData.sessions[convexUrl];

    // If no sessions left, delete the file
    if (Object.keys(rawData.sessions).length === 0) {
      try {
        await fs.unlink(authPath);
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          return false;
        }
        return false;
      }
    }

    // Otherwise, save updated data
    const content = `// Chatroom CLI Authentication
// This file is auto-generated. Do not edit manually.
// Sessions are stored per Convex environment.
// To re-authenticate, run: chatroom auth login
// To logout, run: chatroom auth logout
${JSON.stringify(rawData, null, 2)}
`;
    await fs.writeFile(authPath, content, { encoding: 'utf-8', mode: 0o600 });
    return true;
  }

  // Handle legacy format - just delete the file
  try {
    await fs.unlink(authPath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false;
    }
    return false;
  }
}

/**
 * Check if CLI is authenticated
 */
export async function isAuthenticated(): Promise<boolean> {
  if (getSessionOverride()) return true;
  const data = await loadAuthData();
  return data !== null && !!data.sessionId;
}

/**
 * Get the current session ID (the breakout override wins when installed)
 */
export async function getSessionId(): Promise<SessionId | null> {
  const override = getSessionOverride();
  if (override) return override as SessionId;
  const data = await loadAuthData();
  return data?.sessionId ?? null;
}

/**
 * Get all available sessions (for debugging/error messages)
 */
export async function getAllSessions(): Promise<
  { url: string; sessionId: string; createdAt?: string | undefined }[]
> {
  const rawData = await loadRawAuthData();
  if (!rawData) {
    return [];
  }

  if (isMultiEnvFormat(rawData)) {
    return Object.entries(rawData.sessions).map(([url, data]) => ({
      url,
      sessionId: data.sessionId,
      createdAt: data.createdAt,
    }));
  }

  // Legacy format - always associated with production URL
  const legacyData = rawData as LegacyAuthData;
  if (legacyData.sessionId) {
    return [
      {
        url: PRODUCTION_CONVEX_URL,
        sessionId: legacyData.sessionId,
        createdAt: legacyData.createdAt,
      },
    ];
  }

  return [];
}

/**
 * Check if there are sessions for URLs OTHER than the current one
 * Returns the URLs that have sessions
 */
export async function getOtherSessionUrls(): Promise<string[]> {
  const currentUrl = getConvexUrl();
  const allSessions = await getAllSessions();
  return allSessions.filter((s) => s.url !== currentUrl).map((s) => s.url);
}

/**
 * Get device name for auth requests
 */
export async function getDeviceName(): Promise<string> {
  const os = process.platform;
  const host = hostname();
  return `${host} (${os})`;
}

/**
 * Get CLI version for auth requests
 */
export { getVersion as getCliVersion } from '../../version.js';
