import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import { CLI_GATEWAY_LOG_SOURCE, createCliGatewayLogStore } from './cli-gateway-log-store.js';
import { createLogServer } from '../../../../infrastructure/log-server/index.js';
import { createLogRepository } from '../../../infrastructure/repository/log-repository.js';

function tempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cli-gateway-logs-'));
  return join(dir, 'logs.sqlite');
}

describe('createCliGatewayLogStore', () => {
  test('persists gateway lines under the cli-gateway source and lists them after a restart', () => {
    const path = tempDbPath();
    const first = createLogServer(path);
    const store = createCliGatewayLogStore(first);

    store.append({
      timestamp: 1_000,
      message: 'request task-read chatroom=room-1 role=builder task=task-1',
    });
    first.write({ timestamp: 1_001, level: 'info', source: 'daemon', message: 'unrelated' });

    expect(store.list(100)).toEqual([
      { timestamp: 1_000, message: 'request task-read chatroom=room-1 role=builder task=task-1' },
    ]);
    first.close();

    // A restarted daemon opens the same log database and still lists the line.
    const second = createLogServer(path);
    const persisted = createCliGatewayLogStore(second).list(100);
    expect(persisted).toEqual([
      { timestamp: 1_000, message: 'request task-read chatroom=room-1 role=builder task=task-1' },
    ]);

    const rows = createLogRepository(second.db).queryDaemonHistory({
      source: CLI_GATEWAY_LOG_SOURCE,
    });
    expect(rows.map((row) => row.message)).toEqual([
      'request task-read chatroom=room-1 role=builder task=task-1',
    ]);
    second.close();
  });

  test('lists gateway lines oldest first and respects the limit', () => {
    const server = createLogServer(tempDbPath());
    const store = createCliGatewayLogStore(server);

    for (const timestamp of [1_000, 2_000, 3_000]) {
      store.append({ timestamp, message: `line-${timestamp}` });
    }

    expect(store.list(2)).toEqual([
      { timestamp: 2_000, message: 'line-2000' },
      { timestamp: 3_000, message: 'line-3000' },
    ]);
    server.close();
  });
});
