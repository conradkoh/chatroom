const INVALID_ENV_PORT = 'Invalid CHATROOM_AI_GATEWAY_PORT value';

function assertValidPort(port: number, message: string): number {
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(message);
  }
  return port;
}

/** Resolve the gateway proxy port from an explicit option or `CHATROOM_AI_GATEWAY_PORT`. */
export function resolveAiGatewayPort(
  explicit: number | undefined,
  env: NodeJS.ProcessEnv = process.env
): number {
  if (explicit !== undefined) return assertValidPort(explicit, 'Invalid AI Gateway port');
  const raw = env.CHATROOM_AI_GATEWAY_PORT?.trim();
  if (!raw) return 0;
  if (!/^\d+$/.test(raw)) throw new Error(INVALID_ENV_PORT);
  return assertValidPort(Number(raw), INVALID_ENV_PORT);
}
