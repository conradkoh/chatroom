/**
 * `chatroom machine breakout-credential set|remove|status`.
 *
 * The Claude credential is stored per machine and per Convex URL under
 * ~/.chatroom/breakout/claude-credential.json (0600). `set` reads the secret
 * from piped stdin or a hidden TTY prompt — never from argv — and the backend
 * is told only `{ configured, kind }`.
 */

import type { SessionId } from 'convex-helpers/server/sessions';

import { api } from '../../api.js';
import { getSessionId } from '../../infrastructure/auth/storage.js';
import {
  readBreakoutCredential,
  removeBreakoutCredential,
  writeBreakoutCredential,
  type BreakoutCredential,
  type BreakoutCredentialKind,
} from '../../infrastructure/breakout/claude-credential-store.js';
import { getConvexClient, getConvexUrl } from '../../infrastructure/convex/client.js';
import { getMachineId } from '../../infrastructure/machine/index.js';
import { getErrorMessage } from '../../utils/convex-error.js';
import { createDefaultReadSecretDeps, readSecret } from '../../utils/read-secret.js';

const OAUTH_TOKEN_PREFIX = 'sk-ant-oat';
const API_KEY_PREFIX = 'sk-ant-api';

/** What each credential kind is expected to look like. A mismatch only warns. */
const EXPECTED_SHAPE: Record<BreakoutCredentialKind, { prefix: string; label: string }> = {
  oauth_token: { prefix: OAUTH_TOKEN_PREFIX, label: 'a Claude setup token' },
  api_key: { prefix: API_KEY_PREFIX, label: 'an Anthropic API key' },
};

export type CredentialSyncResult =
  'ok' | 'unregistered' | 'unauthenticated' | { readonly failed: string };

export class BreakoutCredentialCommandError extends Error {
  constructor(
    readonly code: 'EMPTY_CREDENTIAL',
    message: string
  ) {
    super(message);
    this.name = 'BreakoutCredentialCommandError';
  }
}

export interface BreakoutCredentialCommandDeps {
  readonly convexUrl: string;
  readSecret: () => Promise<string>;
  read: (convexUrl: string) => Promise<BreakoutCredential | null>;
  write: (
    convexUrl: string,
    credential: { kind: BreakoutCredentialKind; secret: string }
  ) => Promise<void>;
  remove: (convexUrl: string) => Promise<boolean>;
  updateStatus: (input: {
    configured: boolean;
    kind?: BreakoutCredentialKind | undefined;
  }) => Promise<CredentialSyncResult>;
  out: (line: string) => void;
  warn: (line: string) => void;
}

/**
 * Reports the backend status update. Only `configured` and `kind` are sent, plus
 * the session and machine id. Every failure is returned, never thrown, because
 * the local store is the source of truth.
 */
async function defaultUpdateStatus(input: {
  configured: boolean;
  kind?: BreakoutCredentialKind | undefined;
}): Promise<CredentialSyncResult> {
  const machineId = await getMachineId();
  if (!machineId) return 'unregistered';
  const sessionId = await getSessionId();
  if (!sessionId) return 'unauthenticated';
  return sendCredentialStatus({ sessionId, machineId, ...input });
}

/** Sends the status to the backend. Failures are returned, never thrown. */
async function sendCredentialStatus(input: {
  sessionId: SessionId;
  machineId: string;
  configured: boolean;
  kind?: BreakoutCredentialKind | undefined;
}): Promise<CredentialSyncResult> {
  try {
    const client = await getConvexClient();
    await client.mutation(api.breakoutRooms.updateMachineBreakoutCredentialStatus, {
      sessionId: input.sessionId,
      machineId: input.machineId,
      configured: input.configured,
      ...(input.kind ? { kind: input.kind } : {}),
    });
    return 'ok';
  } catch (error) {
    return { failed: getErrorMessage(error) };
  }
}

function createDefaultBreakoutCredentialDeps(): BreakoutCredentialCommandDeps {
  return {
    convexUrl: getConvexUrl(),
    readSecret: () => readSecret(createDefaultReadSecretDeps()),
    read: readBreakoutCredential,
    write: writeBreakoutCredential,
    remove: removeBreakoutCredential,
    updateStatus: defaultUpdateStatus,
    out: (line) => console.log(line),
    warn: (line) => console.error(line),
  };
}

function printSyncHint(sync: CredentialSyncResult, deps: BreakoutCredentialCommandDeps): void {
  if (sync === 'ok') return;
  if (sync === 'unregistered') {
    deps.warn(
      `💡 This machine is not registered for ${deps.convexUrl}; the credential was stored locally. Start the daemon with: chatroom machine daemon start`
    );
    return;
  }
  if (sync === 'unauthenticated') {
    deps.warn(
      `💡 Not authenticated for ${deps.convexUrl}; the credential was stored locally. Run: chatroom auth login`
    );
    return;
  }
  deps.warn(`⚠️  Stored locally, but the backend status was not updated: ${sync.failed}`);
}

function warnIfKindLooksWrong(
  kind: BreakoutCredentialKind,
  secret: string,
  deps: BreakoutCredentialCommandDeps
): void {
  const expected = EXPECTED_SHAPE[kind];
  if (secret.startsWith(expected.prefix)) return;
  deps.warn(
    `⚠️  This value does not look like ${expected.label} (expected ${expected.prefix}…). Storing it anyway.`
  );
}

export async function breakoutCredentialSet(
  options: { apiKey: boolean },
  deps: BreakoutCredentialCommandDeps = createDefaultBreakoutCredentialDeps()
): Promise<void> {
  const kind: BreakoutCredentialKind = options.apiKey ? 'api_key' : 'oauth_token';
  const secret = (await deps.readSecret()).trim();
  if (secret.length === 0) {
    throw new BreakoutCredentialCommandError(
      'EMPTY_CREDENTIAL',
      'No credential provided. Pipe the token on stdin or run this command in a terminal.'
    );
  }
  warnIfKindLooksWrong(kind, secret, deps);

  await deps.write(deps.convexUrl, { kind, secret });
  const sync = await deps.updateStatus({ configured: true, kind });
  deps.out(`✅ Claude credential stored for breakout rooms (kind: ${kind})`);
  printSyncHint(sync, deps);
}

export async function breakoutCredentialRemove(
  deps: BreakoutCredentialCommandDeps = createDefaultBreakoutCredentialDeps()
): Promise<void> {
  await deps.remove(deps.convexUrl);
  const sync = await deps.updateStatus({ configured: false });
  deps.out('✅ Claude credential removed for breakout rooms');
  deps.out('configured: false');
  printSyncHint(sync, deps);
}

export async function breakoutCredentialStatus(
  deps: BreakoutCredentialCommandDeps = createDefaultBreakoutCredentialDeps()
): Promise<void> {
  const credential = await deps.read(deps.convexUrl);
  deps.out(credential ? `configured: yes, kind: ${credential.kind}` : 'configured: no');
}
