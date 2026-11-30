/**
 * Exec environment for the Claude child process inside a room container.
 *
 * The container gets exactly one Claude credential and nothing else that could authenticate as the
 * host user. `names` is what the docker argv carries (`-e NAME`); `values` is what the docker client
 * process env carries. The value never appears in argv.
 *
 * The room also gets the daemon's gateway URL, which is the only host endpoint it may reach. No
 * `CHATROOM_LOCAL_WEB_*` value is ever forwarded: the local web token is host-only.
 */

import { BREAKOUT_ENV } from '../../../../commands/agent-command-surface/command-binding.js';
import type { BreakoutCredential } from '../../../../infrastructure/breakout/breakout-credential-store.js';

/** Keys that may be forwarded from the SDK's env (prefix match). */
const FORWARD_PREFIXES = ['CLAUDE_CODE_', 'CLAUDE_AGENT_SDK_'] as const;

/** Anything provider-shaped is dropped, even if a prefix rule would have allowed it. */
const FORBIDDEN_PREFIXES = [
  'ANTHROPIC_',
  'AWS_',
  'GOOGLE_',
  'CLOUD_ML_',
  'CHATROOM_LOCAL_WEB_',
] as const;

/**
 * Keys that must never be forwarded even though they match a prefix:
 * - CLAUDE_CODE_OAUTH_TOKEN  the host's own credential; the store supplies the room's
 * - CLAUDE_CODE_USE_*        Bedrock/Vertex switches that would re-route authentication
 */
function isForbiddenForward(key: string): boolean {
  return key === 'CLAUDE_CODE_OAUTH_TOKEN' || key.startsWith('CLAUDE_CODE_USE_');
}

function isForwardable(key: string): boolean {
  return (
    FORWARD_PREFIXES.some((prefix) => key.startsWith(prefix)) &&
    !isForbiddenForward(key) &&
    !FORBIDDEN_PREFIXES.some((prefix) => key.startsWith(prefix))
  );
}

export interface BreakoutExecEnvInput {
  sdkEnv: Record<string, string | undefined>;
  credential: BreakoutCredential;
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

/** The SDK env entries that may cross into the container, sorted by key. */
function forwardedSdkEnv(sdkEnv: Record<string, string | undefined>): Record<string, string> {
  const forwarded: Record<string, string> = {};
  for (const key of Object.keys(sdkEnv).sort()) {
    const value = sdkEnv[key];
    if (value !== undefined && isForwardable(key)) forwarded[key] = value;
  }
  return forwarded;
}

/**
 * Exactly one credential. The other kind's variable can never be present: it is either a forbidden
 * prefix (ANTHROPIC_) or an excluded key (CLAUDE_CODE_OAUTH_TOKEN).
 */
function credentialEnv(credential: BreakoutCredential): Record<string, string> {
  return credential.kind === 'oauth_token'
    ? { CLAUDE_CODE_OAUTH_TOKEN: credential.secret }
    : { ANTHROPIC_API_KEY: credential.secret };
}

export function buildBreakoutExecEnv(input: BreakoutExecEnvInput): BreakoutExecEnv {
  const values: Record<string, string> = {
    ...forwardedSdkEnv(input.sdkEnv),
    ...credentialEnv(input.credential),
    [BREAKOUT_ENV.session]: input.breakoutSessionId,
    [BREAKOUT_ENV.chatroomId]: input.chatroomId,
    [BREAKOUT_ENV.gatewayUrl]: input.gatewayUrl,
    GIT_EDITOR: 'true',
    GIT_SEQUENCE_EDITOR: 'true',
  };
  if (input.containerConvexUrl !== null) values.CHATROOM_CONVEX_URL = input.containerConvexUrl;

  return { names: Object.keys(values), values };
}
