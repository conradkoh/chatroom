/**
 * Durable CLI gateway log store.
 *
 * Gateway log lines persist through the daemon log server under the
 * `cli-gateway` source, so they survive a restart and appear in
 * `chatroom logs --source cli-gateway` and `chatroom debug`.
 */
import type { LogServer } from '../../../../infrastructure/log-server/index.js';
import { createLogRepository } from '../../../infrastructure/repository/log-repository.js';
import type { CliGatewayLogStore } from '../service/cli-gateway-service.js';

/** Log source every gateway line persists under. */
export const CLI_GATEWAY_LOG_SOURCE = 'cli-gateway';

export function createCliGatewayLogStore(logServer: LogServer): CliGatewayLogStore {
  return {
    append: (entry) =>
      logServer.write({
        timestamp: entry.timestamp,
        level: 'info',
        source: CLI_GATEWAY_LOG_SOURCE,
        message: entry.message,
      }),
    list: (limit) => {
      // Flush buffered lines so `chatroom debug` sees the request just handled.
      logServer.flush();
      return createLogRepository(logServer.db)
        .queryDaemonHistory({ source: CLI_GATEWAY_LOG_SOURCE, limit })
        .map((row) => ({ timestamp: row.timestamp, message: row.message }));
    },
  };
}
