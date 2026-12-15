import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { requestLocalDaemon } from './local-daemon.js';
import { startLocalWebServer } from '../../daemon/local-web/server/create-local-web-server.js';

const MACHINE = 'machine-1';

let home: string;
let server: Awaited<ReturnType<typeof startLocalWebServer>>;

beforeEach(async () => {
  home = await fs.mkdtemp(join(tmpdir(), 'local-daemon-test-'));
  server = await startLocalWebServer({ host: '127.0.0.1', port: 0 });
});

afterEach(async () => {
  await server.stop();
  await fs.rm(home, { recursive: true, force: true });
});

describe('requestLocalDaemon', () => {
  it('requests the daemon API without a token file or options', async () => {
    const health = await requestLocalDaemon(server.port, 'health.get');

    expect(health).toEqual({ status: 'ok', service: 'v2-local-web', port: server.port });
    await expect(
      fs.access(join(home, '.chatroom', 'daemon', MACHINE, 'local-web.token'))
    ).rejects.toThrow();
  });
});
