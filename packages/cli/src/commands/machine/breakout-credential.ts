/**
 * `chatroom machine breakout-credential set|remove|status`.
 *
 * The breakout credential is stored per machine, per Convex URL and per provider
 * under ~/.chatroom/breakout/credentials.json (0600). A legacy
 * claude-credential.json is still read for anthropic and is never written or
 * deleted. `set` reads the secret from piped stdin or a hidden TTY prompt — never
 * from argv — and the backend is told only `{ provider, configured, kind }`.
 *
 * Both input modes settle within a total deadline, local confirmation is printed
 * before the presence mutation, and the mutation is bounded to 10 seconds. An
 * attempted but unconfirmed mutation rejects with exit code 1 without undoing
 * local work; an unregistered or unauthenticated machine keeps exit code 0.
 */

import { ConvexHttpClient } from 'convex/browser';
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
import { getConvexUrl, isClientLoggingEnabled } from '../../infrastructure/convex/client.js';
import { getMachineId } from '../../infrastructure/machine/index.js';
import { getErrorMessage } from '../../utils/convex-error.js';
import {
  DEFAULT_SECRET_INPUT_TIMEOUT_MS,
  ReadSecretError,
  createDefaultReadSecretDeps,
  readSecret,
} from '../../utils/read-secret.js';

const OAUTH_TOKEN_PREFIX = 'sk-ant-oat';
const API_KEY_PREFIX = 'sk-ant-api';
const ANTHROPIC_PREFIX = 'sk-ant-';

/** Total backend presence report budget; the timer also spans the JSON body. */
const CREDENTIAL_STATUS_SYNC_TIMEOUT_MS = 10_000;

/** After the outer trim, these cannot be credential material. */
const UNSAFE_CREDENTIAL_CONTENT = /[\s\u0000-\u001f\u007f-\u009f]/u;

/** What each anthropic credential kind is expected to look like. A mismatch only warns. */
const EXPECTED_ANTHROPIC_SHAPE: Record<BreakoutCredentialKind, { prefix: string; label: string }> =
  {
    oauth_token: { prefix: OAUTH_TOKEN_PREFIX, label: 'a Claude setup token' },
    api_key: { prefix: API_KEY_PREFIX, label: 'an Anthropic API key' },
  };

export type CredentialSyncResult =
  'ok' | 'unregistered' | 'unauthenticated' | { readonly failed: string };

export type BreakoutCredentialCommandErrorCode =
  | 'EMPTY_CREDENTIAL'
  | 'INVALID_PROVIDER'
  | 'INVALID_PROVIDER_OPTION'
  | 'INVALID_INPUT_TIMEOUT'
  | 'INPUT_CANCELLED'
  | 'INPUT_TIMED_OUT'
  | 'INPUT_READ_FAILED'
  | 'INVALID_CREDENTIAL'
  | 'STATUS_SYNC_FAILED';

export class BreakoutCredentialCommandError extends Error {
  constructor(
    readonly code: BreakoutCredentialCommandErrorCode,
    message: string,
    readonly exitCode: 1 | 130 = 1
  ) {
    super(message);
    this.name = 'BreakoutCredentialCommandError';
  }
}

export interface BreakoutCredentialCommandDeps {
  readonly convexUrl: string;
  readSecret: (options: { timeoutMs: number }) => Promise<string>;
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
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CREDENTIAL_STATUS_SYNC_TIMEOUT_MS);
  try {
    // A command-scoped client keeps the singleton (and global fetch) untouched:
    // aborting must cancel this request only, including while its body is read.
    const commandScopedFetch = ((
      resource: Parameters<typeof globalThis.fetch>[0],
      init?: Parameters<typeof globalThis.fetch>[1]
    ) =>
      globalThis.fetch(resource, {
        ...init,
        signal: controller.signal,
      })) as typeof globalThis.fetch;
    const client = new ConvexHttpClient(getConvexUrl(), {
      logger: isClientLoggingEnabled(),
      fetch: commandScopedFetch,
    });
    await client.mutation(api.breakoutRooms.updateMachineBreakoutCredentialStatus, {
      sessionId: input.sessionId,
      machineId: input.machineId,
      provider: input.provider,
      configured: input.configured,
      ...(input.kind ? { kind: input.kind } : {}),
    });
    return 'ok';
  } catch (error) {
    return {
      failed: controller.signal.aborted ? 'timed out after 10 seconds' : getErrorMessage(error),
    };
  } finally {
    clearTimeout(timer);
  }
}

function createDefaultBreakoutCredentialDeps(): BreakoutCredentialCommandDeps {
  return {
    convexUrl: getConvexUrl(),
    readSecret: (options) =>
      readSecret(
        createDefaultReadSecretDeps(),
        `Breakout credential (input hidden; Enter or Ctrl-D submits; Ctrl-C cancels; timeout: ${options.timeoutMs / 1000} seconds): `,
        { timeoutMs: options.timeoutMs }
      ),
    readAll: readBreakoutCredentials,
    write: writeBreakoutCredential,
    remove: removeBreakoutCredential,
    updateStatus: defaultUpdateStatus,
    out: (line) => console.log(line),
    warn: (line) => console.error(line),
  };
}

interface SyncCompletionContext {
  operation: 'set' | 'remove';
  provider: BreakoutProvider;
  retryCommand: string;
}

/**
 * One prerequisite/failure policy for both commands. Local truth is already on
 * stdout when this runs; only an attempted-but-unconfirmed report rejects.
 */
// fallow-ignore-next-line complexity
function completeCredentialSync(
  sync: CredentialSyncResult,
  context: SyncCompletionContext,
  deps: BreakoutCredentialCommandDeps
): void {
  if (sync === 'ok') return;
  const localTruth =
    context.operation === 'set'
      ? 'The credential is stored locally'
      : 'The local removal is complete';
  if (sync === 'unregistered') {
    deps.warn(
      `💡 This machine is not registered for ${deps.convexUrl}; ${localTruth}. Start the daemon with: chatroom machine daemon start`
    );
    return;
  }
  if (sync === 'unauthenticated') {
    deps.warn(
      `💡 Not authenticated for ${deps.convexUrl}; ${localTruth}. Run: chatroom auth login. Then retry: ${context.retryCommand}`
    );
    return;
  }
  const tail = context.operation === 'set' ? ' (provide the credential again).' : '.';
  throw new BreakoutCredentialCommandError(
    'STATUS_SYNC_FAILED',
    `Backend credential status was not confirmed (${sync.failed}). ${localTruth}; breakout availability may still show the previous status. Check your connection, then retry: ${context.retryCommand}${tail}`
  );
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

/** Default and override both resolve to whole seconds in 1–86400. */
// fallow-ignore-next-line complexity
function resolveInputTimeoutSeconds(value: number | undefined): number {
  if (value === undefined) return DEFAULT_SECRET_INPUT_TIMEOUT_MS / 1000;
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < 1 || value > 86_400) {
    throw new BreakoutCredentialCommandError(
      'INVALID_INPUT_TIMEOUT',
      '--input-timeout-seconds must be an integer from 1 to 86400. Retry with --input-timeout-seconds 600.'
    );
  }
  return value;
}

function setRetryCommand(provider: BreakoutProvider, kind: BreakoutCredentialKind): string {
  const apiKeySuffix = provider === 'anthropic' && kind === 'api_key' ? ' --api-key' : '';
  return `chatroom machine breakout-credential set --provider ${provider}${apiKeySuffix}`;
}

function removeRetryCommand(provider: BreakoutProvider): string {
  return `chatroom machine breakout-credential remove --provider ${provider}`;
}

/** Known reader outcomes become typed presentation errors; anything else propagates. */
// fallow-ignore-next-line complexity
function mapReadSecretError(
  error: unknown,
  context: { retryCommand: string; seconds: number }
): unknown {
  if (!(error instanceof ReadSecretError)) return error;
  switch (error.code) {
    case 'CANCELLED':
      return new BreakoutCredentialCommandError(
        'INPUT_CANCELLED',
        `Credential input cancelled. Nothing was stored. Retry: ${context.retryCommand}`,
        130
      );
    case 'TIMED_OUT':
      return new BreakoutCredentialCommandError(
        'INPUT_TIMED_OUT',
        `Credential input timed out after ${context.seconds} seconds. Nothing was stored. Complete token setup, then retry: ${context.retryCommand}. For more time, add --input-timeout-seconds with a larger value (maximum 86400).`
      );
    case 'READ_FAILED':
      return new BreakoutCredentialCommandError(
        'INPUT_READ_FAILED',
        `Could not read credential input. Nothing was stored. Pipe the credential to ${context.retryCommand} or run it in a terminal.`
      );
    default:
      return error;
  }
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
  options: {
    apiKey: boolean;
    provider?: string | undefined;
    inputTimeoutSeconds?: number | undefined;
  },
  deps: BreakoutCredentialCommandDeps = createDefaultBreakoutCredentialDeps()
): Promise<void> {
  const provider = resolveProvider(options.provider);
  const kind = resolveKind(provider, options.apiKey);
  const seconds = resolveInputTimeoutSeconds(options.inputTimeoutSeconds);
  const retryCommand = setRetryCommand(provider, kind);

  let raw: string;
  try {
    raw = await deps.readSecret({ timeoutMs: seconds * 1000 });
  } catch (error) {
    throw mapReadSecretError(error, { retryCommand, seconds });
  }

  const secret = raw.trim();
  if (secret.length === 0) {
    throw new BreakoutCredentialCommandError(
      'EMPTY_CREDENTIAL',
      'No credential provided. Pipe the token on stdin or run this command in a terminal.'
    );
  }
  if (UNSAFE_CREDENTIAL_CONTENT.test(secret)) {
    throw new BreakoutCredentialCommandError(
      'INVALID_CREDENTIAL',
      `Credential contains whitespace or control characters, including terminal paste markers. Nothing was stored. Retry: ${retryCommand} and paste only the credential, without escape sequences or extra lines.`
    );
  }
  warnIfShapeLooksWrong(provider, kind, secret, deps);

  await deps.write(deps.convexUrl, provider, { kind, secret });
  // Local truth is visible before any network wait can stall.
  deps.out(`✅ ${provider} credential stored for breakout rooms (kind: ${kind})`);
  const sync = await deps.updateStatus({ provider, configured: true, kind });
  completeCredentialSync(sync, { operation: 'set', provider, retryCommand }, deps);
}

export async function breakoutCredentialRemove(
  options: { provider?: string | undefined },
  deps: BreakoutCredentialCommandDeps = createDefaultBreakoutCredentialDeps()
): Promise<void> {
  const provider = resolveProvider(options.provider);
  const retryCommand = removeRetryCommand(provider);
  await deps.remove(deps.convexUrl, provider);
  // A legacy anthropic token is not removable from here, so re-read the truth.
  const remaining = (await deps.readAll(deps.convexUrl))[provider] ?? null;
  const syncInput = statusAfterRemove(provider, remaining);
  deps.out(`✅ ${provider} credential removed for breakout rooms`);
  deps.out(describeProvider(provider, remaining));
  if (provider === 'anthropic' && remaining) {
    deps.warn(
      '⚠️  A legacy Claude credential is still stored at ~/.chatroom/breakout/claude-credential.json and is still used for anthropic. Delete that file to remove it.'
    );
  }
  const sync = await deps.updateStatus(syncInput);
  completeCredentialSync(sync, { operation: 'remove', provider, retryCommand }, deps);
}

export async function breakoutCredentialStatus(
  deps: BreakoutCredentialCommandDeps = createDefaultBreakoutCredentialDeps()
): Promise<void> {
  const credentials = await deps.readAll(deps.convexUrl);
  for (const provider of BREAKOUT_PROVIDERS) {
    deps.out(describeProvider(provider, credentials[provider] ?? null));
  }
}
