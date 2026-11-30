/**
 * Exec environment for a harness child process inside a room container.
 *
 * The container gets exactly the one credential its harness needs and nothing else that could
 * authenticate as the host user. `names` is what the docker argv carries (`-e NAME`); `values` is
 * what the docker client process env carries. The value never appears in argv.
 *
 * The room also gets the daemon's gateway URL, which is the only host endpoint it may reach. No
 * `CHATROOM_LOCAL_WEB_*` value is ever forwarded: the local web token is host-only.
 *
 * Claude's session env names cross into a `claude-sdk` room only; a Pi or OpenCode room gets no
 * `CLAUDE_CODE_*` or `CLAUDE_AGENT_SDK_*` name at all.
 */

import {
  BREAKOUT_CREDENTIAL_COMMANDS,
  BREAKOUT_PROVIDER_FOR_HARNESS,
  type BreakoutSupportedHarness,
} from '@workspace/backend/src/domain/entities/breakout-room.js';

import { BreakoutRuntimeError } from './breakout-errors.js';
import { BREAKOUT_ENV } from '../../../../commands/agent-command-surface/command-binding.js';
import type {
  BreakoutCredential,
  BreakoutCredentials,
  BreakoutProvider,
} from '../../../../infrastructure/breakout/breakout-credential-store.js';

/**
 * Claude's own env names cross into a `claude-sdk` room only: they are the SDK's session plumbing
 * (`CLAUDE_CODE_SESSION_ID`, `CLAUDE_CODE_MESSAGING_TOKEN`, …), which means nothing to a Pi or
 * OpenCode process, and some of them can authenticate as the host user. A non-Claude room gets none.
 */
const CLAUDE_FORWARD_PREFIXES = ['CLAUDE_CODE_', 'CLAUDE_AGENT_SDK_'] as const;

/** Anything provider-shaped is dropped, even if a prefix rule would have allowed it. */
const FORBIDDEN_PREFIXES = [
  'ANTHROPIC_',
  'AWS_',
  'GOOGLE_',
  'CLOUD_ML_',
  'CHATROOM_LOCAL_WEB_',
  // The room's OpenCode credential comes from the machine store, never from the SDK env; Pi's own
  // provider keys are user-wide and must not reach a container.
  'OPENCODE_',
  'OPENCODE_GO_',
  'PI_',
] as const;

/**
 * Keys that must never be forwarded even though they match a prefix:
 * - CLAUDE_CODE_OAUTH_TOKEN  the host's own credential; the store supplies the room's
 * - CLAUDE_CODE_USE_*        Bedrock/Vertex switches that would re-route authentication
 */
function isForbiddenForward(key: string): boolean {
  return key === 'CLAUDE_CODE_OAUTH_TOKEN' || key.startsWith('CLAUDE_CODE_USE_');
}

function forwardPrefixesFor(harness: BreakoutSupportedHarness): readonly string[] {
  return harness === 'claude-sdk' ? CLAUDE_FORWARD_PREFIXES : [];
}

function isForwardable(key: string, harness: BreakoutSupportedHarness): boolean {
  return (
    forwardPrefixesFor(harness).some((prefix) => key.startsWith(prefix)) &&
    !isForbiddenForward(key) &&
    !FORBIDDEN_PREFIXES.some((prefix) => key.startsWith(prefix))
  );
}

export interface BreakoutExecEnvInput {
  sdkEnv: Record<string, string | undefined>;
  harness: BreakoutSupportedHarness;
  credentials: BreakoutCredentials;
  breakoutSessionId: string;
  chatroomId: string;
  /** Container-reachable URL of the daemon's breakout gateway. */
  gatewayUrl: string;
  /** The container-reachable Convex URL. `null` for production: the container must not set it. */
  containerConvexUrl: string | null;
}

export interface BreakoutExecEnv {
  /** Env names for `-e NAME` in the docker argv, in a deterministic order. */
  names: string[];
  /** Values for the docker client's own environment. */
  values: Record<string, string>;
}

/** The SDK env entries that may cross into the container for this harness, sorted by key. */
function forwardedSdkEnv(
  sdkEnv: Record<string, string | undefined>,
  harness: BreakoutSupportedHarness
): Record<string, string> {
  const forwarded: Record<string, string> = {};
  for (const key of Object.keys(sdkEnv).sort()) {
    const value = sdkEnv[key];
    if (value !== undefined && isForwardable(key, harness)) forwarded[key] = value;
  }
  return forwarded;
}

/** The one credential this harness authenticates with, or a refusal naming the command to run. */
function requireCredential(
  credentials: BreakoutCredentials,
  harness: BreakoutSupportedHarness
): { provider: BreakoutProvider; credential: BreakoutCredential } {
  const provider = BREAKOUT_PROVIDER_FOR_HARNESS[harness];
  const credential = credentials[provider];
  if (!credential) {
    throw new BreakoutRuntimeError(
      'BREAKOUT_HARNESS_CREDENTIAL_MISSING',
      `No ${provider} credential is stored for breakout rooms on this machine. Run \`${BREAKOUT_CREDENTIAL_COMMANDS[provider]}\`.`
    );
  }
  return { provider, credential };
}

/**
 * Refuses before any provisioning when the harness's provider has no stored credential, so a room
 * on a credential-less machine fails in milliseconds instead of after a multi-gigabyte image pull.
 */
export function assertBreakoutHarnessCredential(
  credentials: BreakoutCredentials,
  harness: BreakoutSupportedHarness
): void {
  requireCredential(credentials, harness);
}

/**
 * Exactly the credential this harness needs, and nothing for any other provider. The other
 * providers' variables can never appear: they are forbidden prefixes or an excluded key.
 */
function credentialEnvFor(input: BreakoutExecEnvInput): Record<string, string> {
  const { provider, credential } = requireCredential(input.credentials, input.harness);
  if (provider === 'opencode') return { OPENCODE_API_KEY: credential.secret };
  return credential.kind === 'oauth_token'
    ? { CLAUDE_CODE_OAUTH_TOKEN: credential.secret }
    : { ANTHROPIC_API_KEY: credential.secret };
}

export function buildBreakoutExecEnv(input: BreakoutExecEnvInput): BreakoutExecEnv {
  const values: Record<string, string> = {
    ...forwardedSdkEnv(input.sdkEnv, input.harness),
    ...credentialEnvFor(input),
    [BREAKOUT_ENV.session]: input.breakoutSessionId,
    [BREAKOUT_ENV.chatroomId]: input.chatroomId,
    [BREAKOUT_ENV.gatewayUrl]: input.gatewayUrl,
    GIT_EDITOR: 'true',
    GIT_SEQUENCE_EDITOR: 'true',
  };
  if (input.containerConvexUrl !== null) values.CHATROOM_CONVEX_URL = input.containerConvexUrl;

  return { names: Object.keys(values), values };
}
