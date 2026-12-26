import {
  CLI_GATEWAY_UNAVAILABLE_MESSAGE,
  type HandoffGatewayOps,
  type HandoffResult,
} from './contract.js';
import {
  LocalDaemonServerError,
  requestLocalDaemon,
} from '../../commands/diagnostics/local-daemon.js';
import { resolveLocalWebPort } from '../../daemon/entry/resolve-local-web-port.js';

export function createLocalHandoffGateway(): HandoffGatewayOps {
  return {
    handoff: (args) =>
      requestLocalDaemon<HandoffResult>(resolveLocalWebPort(), 'cli.handoff', args).catch(
        (error) => {
          if (error instanceof LocalDaemonServerError) throw error;
          throw new Error(
            `${CLI_GATEWAY_UNAVAILABLE_MESSAGE} ${error instanceof Error ? error.message : String(error)}`
          );
        }
      ),
  };
}
