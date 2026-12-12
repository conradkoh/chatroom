/**
 * The host-local channel server.
 *
 * One `AF_UNIX` listener at `~/.chatroom/fleets/<urlHash>/fleet.sock`. The
 * socket file is owner-only (0600), so a process of another user cannot
 * connect. There is no TCP or UDP listener anywhere in the fleet.
 *
 * Framing is one JSON object per line, capped at `MAX_LINE_BYTES`.
 */

import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as net from 'node:net';

import type { DaemonDeps } from '../deps.js';
import { FILE_MODE, ensureFleetDir, socketPath } from '../paths.js';
import { MAX_LINE_BYTES, PROTOCOL_VERSION, decodeRequest, encodeLine } from '../protocol.js';
import type { FleetResponse } from '../protocol.js';
import { dispatch } from './dispatch.js';

export interface ChannelServer {
  closed: Promise<void>;
  close(): Promise<void>;
}

function errorResponse(message: string): FleetResponse {
  return {
    v: PROTOCOL_VERSION,
    id: `error-${randomUUID()}`,
    ok: false,
    error: { cause: 'protocol-error', message },
  };
}

function handleConnection(deps: DaemonDeps, socket: net.Socket): void {
  let buffer = '';
  let handled = false;

  socket.on('error', () => {
    // The peer may disconnect mid-request. Nothing to report on this socket.
  });

  // fallow-ignore-next-line complexity
  socket.on('data', (chunk: Buffer) => {
    if (handled) return;
    buffer += chunk.toString('utf8');
    if (Buffer.byteLength(buffer, 'utf8') > MAX_LINE_BYTES) {
      handled = true;
      socket.end(encodeLine(errorResponse('Protocol line is too large.')));
      return;
    }
    const newline = buffer.indexOf('\n');
    if (newline === -1) return;
    handled = true;
    const line = buffer.slice(0, newline);

    let request;
    try {
      request = decodeRequest(line);
    } catch (error) {
      socket.end(encodeLine(errorResponse((error as Error).message)));
      return;
    }

    void dispatch(deps, request).then((response) => {
      socket.end(encodeLine(response));
    });
  });
}

/** Bind the channel socket. A stale socket file from a dead daemon is replaced. */
export async function startChannelServer(deps: DaemonDeps): Promise<ChannelServer> {
  await ensureFleetDir(deps.homeDir, deps.convexUrl);
  const path = socketPath(deps.homeDir, deps.convexUrl);
  await fs.rm(path, { force: true });

  const server = net.createServer((socket) => handleConnection(deps, socket));
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(path);
  });
  await fs.chmod(path, FILE_MODE);

  const closed = new Promise<void>((resolve) => {
    server.once('close', () => resolve());
  });

  return {
    closed,
    close: async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
      await fs.rm(path, { force: true });
    },
  };
}
