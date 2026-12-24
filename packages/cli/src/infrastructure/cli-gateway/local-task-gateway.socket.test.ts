/**
 * End-to-end local socket round trip for `cli.taskRead`.
 *
 * `createLocalTaskGateway` sends one request over the daemon local socket to
 * the `cli.taskRead` handler in `socket-handlers.ts`, which calls the daemon
 * CLI gateway. The gateway reads the task view without a backend transition
 * and starts the task locally through the task service.
 */
import { getFunctionName } from 'convex/server';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { createLocalTaskGateway } from './local-task-gateway.js';
import { api } from '../../api.js';
import type { TaskProjectionFact } from '../../daemon/domain/entities/task-projection.js';
import { resolveLocalWebPort } from '../../daemon/entry/resolve-local-web-port.js';
import { startLocalWebServer } from '../../daemon/local-web/server/create-local-web-server.js';
import { createCliGatewayService } from '../../daemon/services/cli-gateway-service/index.js';
import { createInMemoryTaskDeliverySnapshotStore } from '../../daemon/services/task-service/index.js';

vi.mock('../../daemon/entry/resolve-local-web-port.js', () => ({
  resolveLocalWebPort: vi.fn(),
}));

const request = {
  sessionId: 'session-1',
  chatroomId: 'room-1',
  role: 'builder',
  taskId: 'task-1',
};

const startedProjection: TaskProjectionFact = {
  machineId: 'machine-1',
  taskId: 'task-1',
  status: 'in_progress',
  occurredAt: 5_000,
  startedAt: 5_000,
  assignedTo: 'builder',
  order: { journalId: 'journal-1', sequence: 1 },
};

const servers: Awaited<ReturnType<typeof startLocalWebServer>>[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop();
});

describe('cli.taskRead local socket round trip', () => {
  test('routes a placed role through the daemon gateway, reads the view once, and starts the task locally', async () => {
    const query = vi.fn(async (_fn: unknown, _args: unknown) => ({
      taskId: 'task-1',
      status: 'acknowledged',
      content: 'Task content',
    }));
    const mutation = vi.fn(async (_fn: unknown, _args: unknown) => ({ success: true }));
    const startTask = vi.fn((_args: { chatroomId: string; role: string; taskId: string }) => ({
      kind: 'started' as const,
      projection: startedProjection,
    }));
    const cliGateway = createCliGatewayService({
      backend: { query, mutation } as never,
      port: 0,
      machineId: 'machine-1',
      convexUrl: 'http://test:3210',
      snapshots: createInMemoryTaskDeliverySnapshotStore(),
      taskService: {
        completeActiveTasksForRole: vi.fn(() => []),
        startTask,
        recordHandoffOutcome: vi.fn(async () => undefined),
        loadAssignedTaskForAction: vi.fn(async () => ({ kind: 'missing' as const })),
      },
      resolveSenderAgent: () => undefined,
      log: () => undefined,
    });
    const server = await startLocalWebServer({ host: '127.0.0.1', port: 0 }, { cliGateway });
    servers.push(server);
    vi.mocked(resolveLocalWebPort).mockReturnValue(server.port);

    const result = await createLocalTaskGateway().taskRead(request);

    expect(result).toMatchObject({
      taskId: 'task-1',
      status: 'in_progress',
      content: 'Task content',
    });
    expect(query).toHaveBeenCalledTimes(1);
    expect(getFunctionName(query.mock.calls[0]?.[0] as never)).toBe(
      getFunctionName(api.tasks.getTaskReadView)
    );
    expect(query.mock.calls[0]?.[1]).toEqual({
      sessionId: 'session-1',
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
    });
    expect(startTask).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      role: 'builder',
      taskId: 'task-1',
    });
    const callNames = [
      ...query.mock.calls.map(([fn]) => getFunctionName(fn as never)),
      ...mutation.mock.calls.map(([fn]) => getFunctionName(fn as never)),
    ];
    expect(callNames).not.toContain(getFunctionName(api.tasks.readTask as never));
  });

  test('returns an explicit gateway-unavailable error when no daemon is listening', async () => {
    const server = await startLocalWebServer({ host: '127.0.0.1', port: 0 }, {});
    const port = server.port;
    await server.stop();
    vi.mocked(resolveLocalWebPort).mockReturnValue(port);

    await expect(createLocalTaskGateway().taskRead(request)).rejects.toThrow(
      'CLI gateway unavailable. Start the Chatroom daemon and retry.'
    );
  });
});
