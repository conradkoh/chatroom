import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { Server as SocketIOServer } from 'socket.io';

import type { EventStreamHub } from './event-stream-hub.js';
import { tokensEqual } from './local-web-token.js';
import type { LogStreamHub } from './log-stream-hub.js';
import { routeRequest } from './routes.js';
import { resolveClientDistDir, tryServeStatic } from './serve-static.js';
import { createStreamHub, type StreamHub } from './stream-hub.js';
import type { BackendOps } from '../../../infrastructure/deps/index.js';
import type { AIGatewayRuntime } from '../../ai-gateway/index.js';
import type { PersistenceStore } from '../../infrastructure/persistence/index.js';
import {
  createHarnessStreamRepository,
  createEmptyHarnessStreamRepository,
} from '../../infrastructure/repository/index.js';
import type { LogRepository } from '../../infrastructure/repository/log-repository.js';
import { registerSocketHandlers } from '../../infrastructure/socket/register-handlers.js';
import type { CliGatewayService } from '../../services/cli-gateway-service/index.js';

export type LocalWebServerConfig = {
  host: '127.0.0.1';
  port?: number | undefined;
};

export type LocalWebServerDeps = {
  /**
   * The token the daemon rotated at startup. Every Socket.IO handshake and every `/api/*`
   * or `/events/*` request must present it; only host-side processes can read the file.
   */
  token: string;
  persistence?: PersistenceStore | undefined;
  streamHub?: StreamHub | undefined;
  logRepo?: LogRepository | undefined;
  logStreamHub?: LogStreamHub | undefined;
  eventStreamHub?: EventStreamHub | undefined;
  backend?: BackendOps | undefined;
  sessionId?: string | undefined;
  clientDistDir?: string | undefined;
  debugState?: ((chatroomId: string) => unknown | Promise<unknown>) | undefined;
  cliGateway?: CliGatewayService | undefined;
  aiGateway?: AIGatewayRuntime | undefined;
};

export type LocalWebServerHandle = {
  port: number;
  streamHub: StreamHub;
  stop(): Promise<void>;
};

// fallow-ignore-next-line complexity
export async function startLocalWebServer(
  config: LocalWebServerConfig,
  deps: LocalWebServerDeps
): Promise<LocalWebServerHandle> {
  if (config.host !== '127.0.0.1') {
    throw new Error(`local-web must bind to 127.0.0.1 only (got ${config.host})`);
  }

  const streamHub = deps.streamHub ?? createStreamHub();
  const clientDistDir = deps.clientDistDir ?? resolveClientDistDir();

  const server = createServer((req, res) => {
    // Static assets stay open: the SPA must load before it can present its token.
    if (tryServeStatic(req, res, clientDistDir)) return;
    routeRequest(req, res, { persistence: deps.persistence, streamHub, token: deps.token });
  });

  const port = config.port ?? 0;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, config.host, () => resolve());
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('failed to resolve local-web server address');
  }

  const boundPort = (address as AddressInfo).port;

  const io = new SocketIOServer(server, {
    cors: { origin: false },
    serveClient: false,
  });

  // The Socket.IO endpoint exposes every event. Reject the handshake unless the client presents
  // the token the daemon rotated at startup; the browser reads it from the printed `#token=` link.
  io.use((socket, next) => {
    const presented = (socket.handshake.auth as { token?: string | undefined } | undefined)?.token;
    if (tokensEqual(presented, deps.token)) {
      next();
      return;
    }
    next(new Error('LOCAL_WEB_UNAUTHORIZED'));
  });

  const harnessStreamRepo = deps.persistence
    ? createHarnessStreamRepository(deps.persistence)
    : createEmptyHarnessStreamRepository();

  registerSocketHandlers(io, {
    port: boundPort,
    harnessStreamRepo,
    streamHub,
    logRepo: deps.logRepo,
    logStreamHub: deps.logStreamHub,
    eventStreamHub: deps.eventStreamHub,
    backend: deps.backend,
    sessionId: deps.sessionId,
    debugState: deps.debugState,
    cliGateway: deps.cliGateway,
    aiGateway: deps.aiGateway,
  });

  return {
    port: boundPort,
    streamHub,
    stop() {
      return new Promise<void>((resolve, reject) => {
        void io.close((err) => {
          if (err) {
            reject(err);
            return;
          }
          resolve();
        });
        server.closeAllConnections();
      });
    },
  };
}

export async function createLocalWebServer(
  config: LocalWebServerConfig & { port: number },
  deps: LocalWebServerDeps
): Promise<LocalWebServerHandle> {
  return startLocalWebServer(config, deps);
}
