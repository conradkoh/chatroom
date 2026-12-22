import { describe, expect, test, vi } from 'vitest';

import { createLocalTaskGateway } from './local-task-gateway.js';
import {
  LocalDaemonServerError,
  requestLocalDaemon,
} from '../../commands/diagnostics/local-daemon.js';

vi.mock('../../commands/diagnostics/local-daemon.js', () => ({
  LocalDaemonServerError: class LocalDaemonServerError extends Error {
    readonly code: string | undefined;
    readonly details: unknown | undefined;
    constructor(error: { message?: string | undefined; code?: string | undefined }) {
      super(error.message ?? 'Daemon request failed');
      this.code = error.code;
      this.details = undefined;
    }
  },
  requestLocalDaemon: vi.fn(),
}));
vi.mock('../../daemon/entry/resolve-local-web-port.js', () => ({
  resolveLocalWebPort: vi.fn(() => 18765),
}));

const request = {
  sessionId: 'session-1',
  chatroomId: 'room-1',
  role: 'builder',
  taskId: 'task-1',
};

describe('createLocalTaskGateway', () => {
  test('routes the task view request to the daemon cli.taskRead event', async () => {
    const result = { taskId: 'task-1', status: 'in_progress', content: 'task content' };
    vi.mocked(requestLocalDaemon).mockResolvedValueOnce(result);

    await expect(createLocalTaskGateway().taskRead(request)).resolves.toEqual(result);
    expect(requestLocalDaemon).toHaveBeenCalledWith(18765, 'cli.taskRead', request);
  });

  test('reports an explicit gateway-unavailable error when the daemon gateway is unavailable', async () => {
    vi.mocked(requestLocalDaemon).mockRejectedValueOnce(new Error('connect ECONNREFUSED'));

    await expect(createLocalTaskGateway().taskRead(request)).rejects.toThrow(
      'CLI gateway unavailable. Start the Chatroom daemon and retry. connect ECONNREFUSED'
    );
  });

  test('rethrows a daemon-side rejection unchanged', async () => {
    const rejection = new LocalDaemonServerError({
      message: 'Task is assigned to planner, not builder',
      code: 'CONVEX_ERROR',
    });
    vi.mocked(requestLocalDaemon).mockRejectedValueOnce(rejection);

    await expect(createLocalTaskGateway().taskRead(request)).rejects.toBe(rejection);
  });

  test.each([
    ['a missing content field', { taskId: 'task-1', status: 'in_progress' }, 'content'],
    ['an unknown status', { taskId: 'task-1', status: 'bogus', content: 'task content' }, 'status'],
  ])('rejects a daemon reply with %s', async (_label, reply, field) => {
    vi.mocked(requestLocalDaemon).mockResolvedValueOnce(reply);

    await expect(createLocalTaskGateway().taskRead(request)).rejects.toThrow(
      `Invalid cli.taskRead result: ${field}:`
    );
  });
});
