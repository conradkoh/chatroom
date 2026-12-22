import {
  CLI_GATEWAY_UNAVAILABLE_MESSAGE,
  type CliTaskReadResult,
  type TaskReadGatewayOps,
} from './contract.js';
import {
  LocalDaemonServerError,
  requestLocalDaemon,
} from '../../commands/diagnostics/local-daemon.js';
import { resolveLocalWebPort } from '../../daemon/entry/resolve-local-web-port.js';

/**
 * Task-read client for the daemon CLI gateway.
 *
 * Sends every `task read` request to the local daemon. A daemon rejection
 * (`LocalDaemonServerError`) passes through unchanged; any other failure is
 * reported as the explicit gateway-unavailable error, with no backend fallback.
 */
export function createLocalTaskGateway(): TaskReadGatewayOps {
  return {
    taskRead: (args) =>
      requestLocalDaemon<CliTaskReadResult>(resolveLocalWebPort(), 'cli.taskRead', args).catch(
        (error) => {
          if (error instanceof LocalDaemonServerError) throw error;
          throw new Error(
            `${CLI_GATEWAY_UNAVAILABLE_MESSAGE} ${error instanceof Error ? error.message : String(error)}`
          );
        }
      ),
  };
}
