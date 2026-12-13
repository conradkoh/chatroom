import { mkdtemp, rm, stat } from 'node:fs/promises';
import * as net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { socketPath } from '../paths.js';
import { decodeResponse, encodeLine } from '../protocol.js';
import type { FleetResponse } from '../protocol.js';
import { startChannelServer } from './channel-server.js';
import type { ChannelServer } from './channel-server.js';
import { FakeContainerRuntime } from '../runtime/fake-container-runtime.js';

const BACKEND = 'http://127.0.0.1:3210';

function deps(home: string) {
  return {
    runtime: new FakeContainerRuntime(),
    homeDir: home,
    convexUrl: BACKEND,
    credentialClient: {
      mint: async () => ({ credential: 'crm_channel-token' }),
      revoke: async () => undefined,
      validateHostSession: async () => 'active' as const,
    },
    registrationProbe: { isConnected: async () => true, machineExists: async () => true },
    githubTokenReader: async () => ({
      token: null,
      reason: 'the gh command is not installed',
      code: 'gh-missing' as const,
    }),
  };
}

function send(path: string, line: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(path);
    let buffer = '';
    socket.on('connect', () => socket.write(line));
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
    });
    socket.on('end', () => resolve(buffer));
    socket.on('error', reject);
  });
}

describe('channel server', () => {
  let home: string;
  let server: ChannelServer | null = null;

  beforeEach(async () => {
    // The macOS unix socket limit is 104 bytes. Keep the temporary home short
    // so the scoped `.chatroom/fleets/<hash>/fleet.sock` path fits.
    home = await mkdtemp(join(tmpdir(), 'fleet-sock-'));
  });

  afterEach(async () => {
    await server?.close();
    server = null;
    await rm(home, { recursive: true, force: true });
  });

  it('binds an owner-only unix socket and answers a status request', async () => {
    server = await startChannelServer(deps(home));
    const path = socketPath(home, BACKEND);
    expect((await stat(path)).mode & 0o777).toBe(0o600);

    const raw = await send(path, encodeLine({ v: 2, id: 'r-1', op: 'status', args: {} }));
    const response = decodeResponse(raw) as Extract<FleetResponse, { ok: true }>;
    expect(response.ok).toBe(true);
    expect(response.id).toBe('r-1');
    expect((response.result as { running: boolean }).running).toBe(true);
  });

  it('answers a list request with one array', async () => {
    server = await startChannelServer(deps(home));
    const raw = await send(
      socketPath(home, BACKEND),
      encodeLine({ v: 2, id: 'r-2', op: 'list', args: {} })
    );
    const response = decodeResponse(raw) as Extract<FleetResponse, { ok: true }>;
    expect(response.ok).toBe(true);
    expect(response.result).toEqual([]);
  });

  it('answers a malformed line with protocol-error and does not crash', async () => {
    server = await startChannelServer(deps(home));
    const raw = await send(socketPath(home, BACKEND), 'not json\n');
    const response = decodeResponse(raw) as Extract<FleetResponse, { ok: false }>;
    expect(response.ok).toBe(false);
    expect(response.error.cause).toBe('protocol-error');
  });

  it('answers a failed operation with a named cause', async () => {
    server = await startChannelServer(deps(home));
    const raw = await send(
      socketPath(home, BACKEND),
      encodeLine({ v: 2, id: 'r-3', op: 'ping', args: { machineId: 'missing' } })
    );
    const response = decodeResponse(raw) as Extract<FleetResponse, { ok: false }>;
    expect(response.error.cause).toBe('unknown-machine');
  });
});
