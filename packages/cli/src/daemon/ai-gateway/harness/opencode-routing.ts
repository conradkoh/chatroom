import { getActiveAiGatewayRouting } from '../runtime/active-routing.js';
import type { HarnessGatewayRouting } from '../types.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Build a child-process env that points OpenCode's opencode-go provider at the
 * local gateway, merging any existing `OPENCODE_CONFIG_CONTENT` JSON.
 * Returns `env` unchanged when routing is undefined.
 */
// fallow-ignore-next-line unused-export
export function withOpencodeGatewayEnv(
  env: NodeJS.ProcessEnv,
  routing: HarnessGatewayRouting | undefined
): NodeJS.ProcessEnv {
  if (!routing) return env;

  let config: Record<string, unknown> = {};
  const existing = env.OPENCODE_CONFIG_CONTENT;
  if (existing && existing.trim()) {
    try {
      const parsed: unknown = JSON.parse(existing);
      if (!isRecord(parsed)) return env;
      config = parsed;
    } catch {
      return env;
    }
  }

  const providers = isRecord(config.providers) ? { ...config.providers } : {};
  const provider = isRecord(providers['opencode-go']) ? { ...providers['opencode-go'] } : {};
  const settings = isRecord(provider.settings) ? { ...provider.settings } : {};
  const headers = isRecord(settings.headers) ? { ...settings.headers } : {};

  headers['x-chatroom-gateway-token'] = routing.token;
  settings.baseURL = routing.baseUrl;
  settings.headers = headers;
  provider.settings = settings;
  providers['opencode-go'] = provider;

  return {
    ...env,
    OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...config, providers }),
  };
}

/** Apply the process-wide active gateway routing to an OpenCode child env. */
export function applyActiveOpencodeGatewayEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return withOpencodeGatewayEnv(env, getActiveAiGatewayRouting());
}
