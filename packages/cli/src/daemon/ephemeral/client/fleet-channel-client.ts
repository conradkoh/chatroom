/**
 * The fleet channel client.
 *
 * The commands talk to the daemon through this port. Every call opens one
 * `AF_UNIX` connection, writes one request line and reads one response line.
 * Each call has a timeout, so a dead or wedged daemon can never hang a command.
 */

import { randomUUID } from 'node:crypto';
import * as net from 'node:net';

import { isFleetDaemonAlive } from '../liveness.js';
import { socketPath } from '../paths.js';
import {
  MAX_LINE_BYTES,
  PROTOCOL_VERSION,
  decodeResponse,
  encodeLine,
  parseFleetResult,
} from '../protocol.js';
import type {
  CreateView,
  DaemonStatusView,
  DeleteView,
  FleetMachineView,
  FleetOp,
  FleetOpArgs,
  FleetOpResults,
  FleetRequest,
  PingView,
} from '../protocol.js';
import { FleetCauseError } from '../runtime/errors.js';

export interface FleetChannelClient {
  status(): Promise<DaemonStatusView>;
  create(input: { type: 'docker'; image: string; fromDir?: string }): Promise<CreateView>;
  list(): Promise<FleetMachineView[]>;
  ping(input: { machineId: string }): Promise<PingView>;
  delete(input: { machineId: string }): Promise<DeleteView>;
  shutdown(): Promise<{ stopped: number }>;
}

export interface ConnectFleetOptions {
  requireRunning: boolean;
  homeDir?: string | undefined;
  convexUrl?: string | undefined;
  timeoutMs?: number | undefined;
}

const DEFAULT_CONNECT_TIMEOUT_MS = 5000;
const DEFAULT_CALL_TIMEOUT_MS = 20_000;
const CREATE_CALL_TIMEOUT_MS = 40_000;
const SHUTDOWN_CALL_TIMEOUT_MS = 60_000;

function daemonDownHint(): string[] {
  return ['Run: chatroom ephemeral daemon start', 'Then run: chatroom ephemeral daemon status'];
}

function mapConnectError(error: NodeJS.ErrnoException, path: string): FleetCauseError {
  if (error.code === 'ENOENT' || error.code === 'ECONNREFUSED') {
    return new FleetCauseError(
      'daemon-not-running',
      'The fleet daemon is not running.',
      daemonDownHint()
    );
  }
  return new FleetCauseError(
    'daemon-not-running',
    `Cannot connect to the fleet channel at ${path}.`,
    daemonDownHint()
  );
}

function openSocket(path: string, timeoutMs: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(path);
    const timer = setTimeout(() => {
      socket.destroy();
      reject(
        new FleetCauseError(
          'daemon-not-running',
          'The fleet daemon did not accept the connection.',
          daemonDownHint()
        )
      );
    }, timeoutMs);

    const cleanup = (): void => {
      clearTimeout(timer);
      socket.off('error', onError);
    };
    const onError = (error: NodeJS.ErrnoException): void => {
      cleanup();
      socket.destroy();
      reject(mapConnectError(error, path));
    };

    socket.once('error', onError);
    socket.once('connect', () => {
      cleanup();
      resolve(socket);
    });
  });
}

interface CallOptions {
  homeDir?: string | undefined;
  convexUrl?: string | undefined;
  timeoutMs: number;
}

function call<Op extends FleetOp>(
  op: Op,
  args: FleetOpArgs<Op>,
  options: CallOptions
): Promise<FleetOpResults[Op]> {
  const path = socketPath(options.homeDir, options.convexUrl);
  // `op` and `args` come from one correlated pair, but TypeScript cannot tie
  // a generic key to a generic argument type. The request schema re-checks the
  // pair on the daemon side.
  const request = { v: PROTOCOL_VERSION, id: `r-${randomUUID()}`, op, args } as FleetRequest;

  return openSocket(path, DEFAULT_CONNECT_TIMEOUT_MS).then(
    (socket) =>
      new Promise<FleetOpResults[Op]>((resolve, reject) => {
        let buffer = '';
        let settled = false;

        const finish = (action: () => void): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          socket.destroy();
          action();
        };

        const timer = setTimeout(() => {
          finish(() => {
            reject(
              new FleetCauseError(
                'daemon-not-running',
                'The fleet daemon did not answer in time.',
                ['Run: chatroom ephemeral daemon status']
              )
            );
          });
        }, options.timeoutMs);

        // fallow-ignore-next-line complexity
        socket.on('data', (chunk: Buffer) => {
          buffer += chunk.toString('utf8');
          if (Buffer.byteLength(buffer, 'utf8') > MAX_LINE_BYTES) {
            finish(() => {
              reject(new FleetCauseError('protocol-error', 'The fleet response is too large.'));
            });
            return;
          }
          const newline = buffer.indexOf('\n');
          if (newline === -1) return;
          try {
            const response = decodeResponse(buffer.slice(0, newline));
            if (response.id !== request.id) {
              throw new FleetCauseError('protocol-error', 'The fleet response id does not match.');
            }
            if (response.ok) {
              const result = parseFleetResult(op, response.result);
              finish(() => resolve(result));
            } else {
              finish(() =>
                reject(
                  new FleetCauseError(
                    response.error.cause,
                    response.error.message,
                    response.error.hint
                  )
                )
              );
            }
          } catch (error) {
            finish(() => reject(error));
          }
        });

        socket.on('error', (error) => {
          finish(() => reject(mapConnectError(error as NodeJS.ErrnoException, path)));
        });

        socket.on('end', () => {
          if (settled) return;
          finish(() => {
            reject(
              new FleetCauseError('protocol-error', 'The fleet daemon closed the connection early.')
            );
          });
        });

        socket.write(encodeLine(request));
      })
  );
}

/** Connect to the fleet daemon for one scope and return the command client. */
export async function connectFleet(options: ConnectFleetOptions): Promise<FleetChannelClient> {
  const { homeDir, convexUrl, timeoutMs = DEFAULT_CONNECT_TIMEOUT_MS } = options;

  if (options.requireRunning && !isFleetDaemonAlive(homeDir, convexUrl)) {
    throw new FleetCauseError(
      'daemon-not-running',
      'The fleet daemon is not running.',
      daemonDownHint()
    );
  }

  const socket = await openSocket(socketPath(homeDir, convexUrl), timeoutMs);
  socket.destroy();

  return {
    status: () => call('status', {}, { homeDir, convexUrl, timeoutMs: DEFAULT_CALL_TIMEOUT_MS }),
    create: (input) =>
      call('create', input, { homeDir, convexUrl, timeoutMs: CREATE_CALL_TIMEOUT_MS }),
    list: () => call('list', {}, { homeDir, convexUrl, timeoutMs: DEFAULT_CALL_TIMEOUT_MS }),
    ping: (input) =>
      call('ping', input, { homeDir, convexUrl, timeoutMs: DEFAULT_CALL_TIMEOUT_MS }),
    delete: (input) =>
      call('delete', input, { homeDir, convexUrl, timeoutMs: DEFAULT_CALL_TIMEOUT_MS }),
    shutdown: () =>
      call('shutdown', {}, { homeDir, convexUrl, timeoutMs: SHUTDOWN_CALL_TIMEOUT_MS }),
  };
}

/**
 * Wait for a real status round trip after a detached daemon starts.
 *
 * Readiness is one answered `status` call, never a fixed sleep.
 */
export async function waitForFleetReady(
  ms: number,
  intervalMs: number,
  homeDir?: string,
  convexUrl?: string
): Promise<boolean> {
  const deadline = Date.now() + ms;
  for (;;) {
    try {
      const client = await connectFleet({
        requireRunning: false,
        homeDir,
        convexUrl,
        timeoutMs: 1000,
      });
      await client.status();
      return true;
    } catch {
      // Not ready yet.
    }
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}
