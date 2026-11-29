import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { requestLocalDaemon } from './local-daemon.js';
import { startLocalWebServer } from '../../daemon/local-web/server/create-local-web-server.js';
import { rotateLocalWebToken } from '../../daemon/local-web/server/local-web-token.js';

const MACHINE = 'machine-1';

let home: string;
let token: string;
let server: Awaited<ReturnType<typeof startLocalWebServer>>;

beforeEach(async () => {
  home = await fs.mkdtemp(join(tmpdir(), 'local-daemon-test-'));
  token = await rotateLocalWebToken(MACHINE, home);
  server = await startLocalWebServer({ host: '127.0.0.1', port: 0 }, { token });
});

afterEach(async () => {
  await server.stop();
  await fs.rm(home, { recursive: true, force: true });
});

describe('requestLocalDaemon', () => {
  it('reads the token file for the given machine and home', async () => {
    const health = await requestLocalDaemon(server.port, 'health.get', undefined, {
      machineId: MACHINE,
      homeDir: home,
    });

    expect(health).toEqual({ status: 'ok', service: 'v2-local-web', port: server.port });
  });

  it('honours an explicit token', async () => {
    const health = await requestLocalDaemon(server.port, 'health.get', undefined, { token });

    expect(health).toEqual({ status: 'ok', service: 'v2-local-web', port: server.port });
  });

  it('rejects when the token file is missing', async () => {
    await expect(
      requestLocalDaemon(server.port, 'health.get', undefined, {
        machineId: 'unknown-machine',
        homeDir: home,
      })
    ).rejects.toThrow(/LOCAL_WEB_UNAUTHORIZED|websocket error/);
  });

  it('rejects a wrong token', async () => {
    await expect(
      requestLocalDaemon(server.port, 'health.get', undefined, { token: 'wrong' })
    ).rejects.toThrow(/LOCAL_WEB_UNAUTHORIZED/);
  });
});
