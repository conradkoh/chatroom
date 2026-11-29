/**
 * Which gateway a `chatroom handoff` call uses.
 *
 * A breakout shell is bound by `CHATROOM_BREAKOUT_SESSION`: it must reach the host through the
 * authenticated gateway and never through the host's local web socket, which it cannot authenticate
 * against and must not be able to reach. On the host, the local gateway is unchanged.
 *
 * A missing gateway URL is not a fallback case: the daemon did not provide one, so the handoff is
 * refused with `BREAKOUT_GATEWAY_UNAVAILABLE` rather than being attempted some other way.
 */

import { BREAKOUT_GATEWAY_ERROR_CODES } from './breakout-gateway-error-codes.js';
import { createBreakoutHandoffGateway } from './breakout-handoff-gateway.js';
import { createLocalHandoffGateway } from './local-handoff-gateway.js';
import { BREAKOUT_ENV } from '../../commands/agent-command-surface/command-binding.js';
import { LocalDaemonServerError } from '../../commands/diagnostics/local-daemon.js';
import type { HandoffGatewayOps } from '../../commands/handoff/deps.js';

export interface ResolveHandoffGatewayDeps {
  createBreakout?: (url: string) => HandoffGatewayOps;
  createLocal?: () => HandoffGatewayOps;
}

/** The gateway that refuses every call because the daemon provided no URL. */
function unavailableGateway(message: string): HandoffGatewayOps {
  return {
    handoff: async () => {
      throw new LocalDaemonServerError({
        code: BREAKOUT_GATEWAY_ERROR_CODES.unavailable,
        message,
      });
    },
  };
}

/** The breakout branch: a configured URL, or a gateway that refuses because none was given. */
function breakoutGateway(
  env: NodeJS.ProcessEnv,
  deps: ResolveHandoffGatewayDeps
): HandoffGatewayOps {
  const url = env[BREAKOUT_ENV.gatewayUrl]?.trim();
  if (!url) {
    return unavailableGateway(
      'Breakout gateway unavailable [BREAKOUT_GATEWAY_UNAVAILABLE]: the host daemon did not provide a gateway URL, so the handoff was not recorded. Retry after the daemon restarts.'
    );
  }
  return (
    deps.createBreakout ?? ((gatewayUrl) => createBreakoutHandoffGateway({ url: gatewayUrl }))
  )(url);
}

export function resolveHandoffGateway(
  env: NodeJS.ProcessEnv = process.env,
  deps: ResolveHandoffGatewayDeps = {}
): HandoffGatewayOps {
  // A breakout shell is bound by its session: the local socket is neither reachable nor allowed.
  if (env[BREAKOUT_ENV.session]) return breakoutGateway(env, deps);
  return (deps.createLocal ?? createLocalHandoffGateway)();
}
