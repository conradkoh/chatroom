/**
 * `chatroom machine breakout-credential set|remove|status`.
 *
 * The breakout credential is stored per machine, per Convex URL and per provider
 * under ~/.chatroom/breakout/credentials.json (0600). A legacy
 * claude-credential.json is still read for anthropic and is never written or
 * deleted. `set` reads the secret from piped stdin or a hidden TTY prompt — never
 * from argv — and the backend is told only `{ provider, configured, kind }`.
 */

import type { SessionId } from 'convex-helpers/server/sessions';

import { api } from '../../api.js';
import { getSessionId } from '../../infrastructure/auth/storage.js';
import {
  BREAKOUT_PROVIDERS,
  readBreakoutCredentials,
  removeBreakoutCredential,
  writeBreakoutCredential,
  type BreakoutCredential,
  type BreakoutCredentialKind,
  type BreakoutCredentials,
  type BreakoutProvider,
} from '../../infrastructure/breakout/breakout-credential-store.js';
import { getConvexClient, getConvexUrl } from '../../infrastructure/convex/client.js';
import { getMachineId } from '../../infrastructure/machine/index.js';
import { getErrorMessage } from '../../utils/convex-error.js';
import { createDefaultReadSecretDeps, readSecret } from '../../utils/read-secret.js';

const OAUTH_TOKEN_PREFIX = 'sk-ant-oat';
const API_KEY_PREFIX = 'sk-ant-api';
const ANTHROPIC_PREFIX = 'sk-ant-';

/** What each anthropic credential kind is expected to look like. A mismatch only warns. */
const EXPECTED_ANTHROPIC_SHAPE: Record<BreakoutCredentialKind, { prefix: string; label: string }> =
  {
    oauth_token: { prefix: OAUTH_TOKEN_PREFIX, label: 'a Claude setup token' },
    api_key: { prefix: API_KEY_PREFIX, label: 'an Anthropic API key' },
  };

export type CredentialSyncResult =
  'ok' | 'unregistered' | 'unauthenticated' | { readonly failed: string };

export type BreakoutCredentialCommandErrorCode =
  'EMPTY_CREDENTIAL' | 'INVALID_PROVIDER' | 'INVALID_PROVIDER_OPTION';

export class BreakoutCredentialCommandError extends Error {
  constructor(
    readonly code: BreakoutCredentialCommandErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'BreakoutCredentialCommandError';
  }
}

export interface BreakoutCredentialCommandDeps {
  readonly convexUrl: string;
  readSecret: () => Promise<string>;
  readAll: (convexUrl: string) => Promise<BreakoutCredentials>;
  write: (
    convexUrl: string,
    provider: BreakoutProvider,
    credential: { kind: BreakoutCredentialKind; secret: string }
  ) => Promise<void>;
  remove: (convexUrl: string, provider: BreakoutProvider) => Promise<boolean>;
  updateStatus: (input: {
    provider: BreakoutProvider;
    configured: boolean;
    kind?: BreakoutCredentialKind | undefined;
  }) => Promise<CredentialSyncResult>;
  out: (line: string) => void;
  warn: (line: string) => void;
}

/** Only `{ provider, configured, kind? }` crosses to the backend; never the secret. */
async function defaultUpdateStatus(input: {
  provider: BreakoutProvider;
  configured: boolean;
  kind?: BreakoutCredentialKind | undefined;
}): Promise<CredentialSyncResult> {
  const machineId = await getMachineId();
  if (!machineId) return 'unregistered';
  const sessionId = await getSessionId();
  if (!sessionId) return 'unauthenticated';
  return sendCredentialStatus({ sessionId, machineId, ...input });
}

async function sendCredentialStatus(input: {
  sessionId: SessionId;
  machineId: string;
  provider: BreakoutProvider;
  configured: boolean;
  kind?: BreakoutCredentialKind | undefined;
}): Promise<CredentialSyncResult> {
  try {
    const client = await getConvexClient();
    await client.mutation(api.breakoutRooms.updateMachineBreakoutCredentialStatus, {
      sessionId: input.sessionId,
      machineId: input.machineId,
      provider: input.provider,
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
    readSecret: () =>
      readSecret(createDefaultReadSecretDeps(), 'Breakout credential (input hidden): '),
    readAll: readBreakoutCredentials,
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

function resolveProvider(value: string | undefined): BreakoutProvider {
  if (value === undefined) return 'anthropic';
  const match = BREAKOUT_PROVIDERS.find((provider) => provider === value);
  if (match) return match;
  throw new BreakoutCredentialCommandError(
    'INVALID_PROVIDER',
    `Unknown provider "${value}". Use one of: ${BREAKOUT_PROVIDERS.join(', ')}.`
  );
}

function warnIfShapeLooksWrong(
  provider: BreakoutProvider,
  kind: BreakoutCredentialKind,
  secret: string,
  deps: BreakoutCredentialCommandDeps
): void {
  if (provider === 'opencode') {
    if (secret.startsWith(ANTHROPIC_PREFIX)) {
      deps.warn(
        '⚠️  This value looks like an Anthropic credential, not an OpenCode API key. Storing it anyway.'
      );
    }
    return;
  }
  const expected = EXPECTED_ANTHROPIC_SHAPE[kind];
  if (secret.startsWith(expected.prefix)) return;
  deps.warn(
    `⚠️  This value does not look like ${expected.label} (expected ${expected.prefix}…). Storing it anyway.`
  );
}

function describeProvider(
  provider: BreakoutProvider,
  credential: BreakoutCredential | null
): string {
  return credential
    ? `${provider}: configured, kind: ${credential.kind}`
    : `${provider}: not configured`;
}

/** OpenCode keys are always API keys; `--api-key` is an anthropic-only mode flag. */
function resolveKind(provider: BreakoutProvider, apiKey: boolean): BreakoutCredentialKind {
  if (provider === 'opencode') {
    if (apiKey) {
      throw new BreakoutCredentialCommandError(
        'INVALID_PROVIDER_OPTION',
        '--api-key applies to the anthropic provider; an OpenCode key is always an API key.'
      );
    }
    return 'api_key';
  }
  return apiKey ? 'api_key' : 'oauth_token';
}

/** The backend status for a provider after a removal, from the re-read local truth. */
function statusAfterRemove(
  provider: BreakoutProvider,
  remaining: BreakoutCredential | null
): { provider: BreakoutProvider; configured: boolean; kind?: BreakoutCredentialKind } {
  return remaining
    ? { provider, configured: true, kind: remaining.kind }
    : { provider, configured: false };
}

export async function breakoutCredentialSet(
  options: { apiKey: boolean; provider?: string | undefined },
  deps: BreakoutCredentialCommandDeps = createDefaultBreakoutCredentialDeps()
): Promise<void> {
  const provider = resolveProvider(options.provider);
  const kind = resolveKind(provider, options.apiKey);
  const secret = (await deps.readSecret()).trim();
  if (secret.length === 0) {
    throw new BreakoutCredentialCommandError(
      'EMPTY_CREDENTIAL',
      'No credential provided. Pipe the token on stdin or run this command in a terminal.'
    );
  }
  warnIfShapeLooksWrong(provider, kind, secret, deps);

  await deps.write(deps.convexUrl, provider, { kind, secret });
  const sync = await deps.updateStatus({ provider, configured: true, kind });
  deps.out(`✅ ${provider} credential stored for breakout rooms (kind: ${kind})`);
  printSyncHint(sync, deps);
}

export async function breakoutCredentialRemove(
  options: { provider?: string | undefined },
  deps: BreakoutCredentialCommandDeps = createDefaultBreakoutCredentialDeps()
): Promise<void> {
  const provider = resolveProvider(options.provider);
  await deps.remove(deps.convexUrl, provider);
  // A legacy anthropic token is not removable from here, so re-read the truth.
  const remaining = (await deps.readAll(deps.convexUrl))[provider] ?? null;
  const sync = await deps.updateStatus(statusAfterRemove(provider, remaining));
  deps.out(`✅ ${provider} credential removed for breakout rooms`);
  deps.out(describeProvider(provider, remaining));
  if (provider === 'anthropic' && remaining) {
    deps.warn(
      '⚠️  A legacy Claude credential is still stored at ~/.chatroom/breakout/claude-credential.json and is still used for anthropic. Delete that file to remove it.'
    );
  }
  printSyncHint(sync, deps);
}

export async function breakoutCredentialStatus(
  deps: BreakoutCredentialCommandDeps = createDefaultBreakoutCredentialDeps()
): Promise<void> {
  const credentials = await deps.readAll(deps.convexUrl);
  for (const provider of BREAKOUT_PROVIDERS) {
    deps.out(describeProvider(provider, credentials[provider] ?? null));
  }
}
