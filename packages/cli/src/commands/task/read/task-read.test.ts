/**
 * Task Read Effect Pipeline Tests
 *
 * Tests the pure Effect pipelines (taskReadEffect) using test layers. These
 * tests verify typed error handling and business logic without
 * testing process.exit behavior (which belongs in boundary tests).
 */

import { getFunctionName } from 'convex/server';
import type { SessionId } from 'convex-helpers/server/sessions';
import { Cause, Effect, Layer } from 'effect';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { taskReadEffect, type TaskReadError, type TaskReadOptions } from './index.js';
import { api } from '../../../api.js';
import type {
  CliTaskReadRequest,
  CliTaskReadResult,
} from '../../../infrastructure/cli-gateway/contract.js';
import {
  BackendService,
  SessionService,
  TaskReadGatewayServiceLive,
} from '../../../infrastructure/services/index.js';
import { LocalDaemonServerError } from '../../diagnostics/local-daemon.js';

// ─── Test Helpers ──────────────────────────────────────────────────────────

type QueryConfig = {
  placed?: boolean;
  agentType?: 'remote' | 'custom';
  queryError?: Error;
};
type MutationConfig = { mutationResponse?: unknown | Error };

/** Backend service with a placement query and the custom-role read mutation. */
function makeTestBackend(config: QueryConfig & MutationConfig = {}) {
  const placementQuery = getFunctionName(api.agents.getLastSentLaunchRequest);
  const query = vi.fn((endpoint: any, _args: unknown) => {
    if (config.queryError) return Effect.fail(config.queryError) as any;
    if (getFunctionName(endpoint) === placementQuery) {
      const launchRequest =
        config.agentType !== undefined
          ? { agentType: config.agentType }
          : config.placed
            ? { agentType: 'remote' }
            : null;
      return Effect.succeed(launchRequest) as any;
    }
    return Effect.succeed(null) as any;
  });
  const mutation = vi.fn((_endpoint: any, _args: unknown) => {
    if (config.mutationResponse instanceof Error) {
      return Effect.fail(config.mutationResponse) as any;
    }
    return Effect.succeed(config.mutationResponse) as any;
  });
  return {
    query,
    mutation,
    layer: Layer.succeed(BackendService, {
      query,
      mutation,
      action: vi.fn(() => Effect.fail(new Error('Action not used in task read')) as any),
    }),
  };
}

/** Create a test session service with configurable responses */
function makeTestSession(config: {
  sessionId?: string | null | undefined;
  convexUrl?: string | undefined;
  otherUrls?: string[] | undefined;
}) {
  return Layer.succeed(SessionService, {
    getSessionId: () =>
      Effect.succeed(
        (config.sessionId !== undefined
          ? config.sessionId
          : 'test-session-id') as unknown as SessionId
      ),
    getConvexUrl: () => Effect.succeed(config.convexUrl ?? 'https://test.convex.cloud'),
    getOtherSessionUrls: () => Effect.succeed(config.otherUrls ?? []),
  });
}

function makeGateway(taskRead: (args: CliTaskReadRequest) => Promise<CliTaskReadResult>) {
  const spy = vi.fn(taskRead);
  return { spy, layer: TaskReadGatewayServiceLive({ taskRead: spy }) };
}

const validChatroomId = 'jn7fmvz7sd76z5wwgj1m7ty6vd7z81x2'; // 32 chars - valid
const validTaskId = 'md75t2t0c3t3mrfy7gta1s9hg588c0rh'; // 32 chars - valid
const validOptions: TaskReadOptions = {
  role: 'builder',
  taskId: validTaskId,
};

const gatewayResult: CliTaskReadResult = {
  taskId: validTaskId,
  status: 'in_progress',
  content: 'Test task content',
};

function errorOf(exit: { _tag: string; cause?: unknown }): TaskReadError | null {
  if (exit._tag !== 'Failure') return null;
  return Cause.findErrorOption(exit.cause as never).pipe((option) =>
    option._tag === 'Some' ? (option.value as TaskReadError) : null
  );
}

// ─── Tests ─────────────────────────────────────────────────────────────────

describe('taskReadEffect', () => {
  // Mock console.log to avoid test output pollution
  const originalLog = console.log;
  beforeEach(() => {
    console.log = vi.fn();
  });
  afterEach(() => {
    console.log = originalLog;
  });

  test('a placed role reads through the daemon gateway and never calls api.tasks.readTask', async () => {
    const backend = makeTestBackend({ placed: true });
    const gateway = makeGateway(async () => gatewayResult);
    const layer = Layer.mergeAll(
      backend.layer,
      gateway.layer,
      makeTestSession({ sessionId: 'test-session' })
    );

    const exit = await Effect.runPromiseExit(
      taskReadEffect(validChatroomId, validOptions).pipe(Effect.provide(layer))
    );

    expect(exit._tag).toBe('Success');
    expect(gateway.spy).toHaveBeenCalledWith({
      sessionId: 'test-session',
      chatroomId: validChatroomId,
      role: 'builder',
      taskId: validTaskId,
    });
    expect(backend.mutation).not.toHaveBeenCalled();
    expect(console.log).toHaveBeenCalled();
  });

  test('a placed role prints the gateway status and content', async () => {
    const backend = makeTestBackend({ placed: true });
    const gateway = makeGateway(async () => ({
      ...gatewayResult,
      status: 'in_progress',
      content: 'Gateway task content',
    }));
    const layer = Layer.mergeAll(backend.layer, gateway.layer, makeTestSession({}));

    await Effect.runPromise(
      taskReadEffect(validChatroomId, validOptions).pipe(Effect.provide(layer))
    );

    const printed = vi.mocked(console.log).mock.calls[0]?.[0] as string;
    expect(printed).toContain('Gateway task content');
    expect(printed).toContain('Status: in_progress');
  });

  test('a custom role without a placement keeps the direct backend readTask call', async () => {
    const backend = makeTestBackend({
      placed: false,
      mutationResponse: { taskId: validTaskId, status: 'in_progress', content: 'Custom content' },
    });
    const gateway = makeGateway(async () => gatewayResult);
    const layer = Layer.mergeAll(backend.layer, gateway.layer, makeTestSession({}));

    const exit = await Effect.runPromiseExit(
      taskReadEffect(validChatroomId, validOptions).pipe(Effect.provide(layer))
    );

    expect(exit._tag).toBe('Success');
    expect(gateway.spy).not.toHaveBeenCalled();
    expect(backend.mutation).toHaveBeenCalledTimes(1);
    expect(getFunctionName(backend.mutation.mock.calls[0]?.[0])).toBe(
      getFunctionName(api.tasks.readTask)
    );
    expect(backend.mutation.mock.calls[0]?.[1]).toMatchObject({
      chatroomId: validChatroomId,
      role: 'builder',
      taskId: validTaskId,
    });
  });

  test('a custom agent role keeps the direct backend readTask call', async () => {
    const backend = makeTestBackend({
      agentType: 'custom',
      mutationResponse: { taskId: validTaskId, status: 'in_progress', content: 'Custom content' },
    });
    const gateway = makeGateway(async () => gatewayResult);
    const layer = Layer.mergeAll(backend.layer, gateway.layer, makeTestSession({}));

    const exit = await Effect.runPromiseExit(
      taskReadEffect(validChatroomId, validOptions).pipe(Effect.provide(layer))
    );

    expect(exit._tag).toBe('Success');
    expect(gateway.spy).not.toHaveBeenCalled();
    expect(backend.mutation).toHaveBeenCalledTimes(1);
    expect(getFunctionName(backend.mutation.mock.calls[0]?.[0])).toBe(
      getFunctionName(api.tasks.readTask)
    );
  });

  test('reports the gateway-unavailable error and does not fall back to the backend', async () => {
    const backend = makeTestBackend({ placed: true });
    const gateway = makeGateway(async () => {
      throw new Error(
        'CLI gateway unavailable. Start the Chatroom daemon and retry. connect ECONNREFUSED'
      );
    });
    const layer = Layer.mergeAll(backend.layer, gateway.layer, makeTestSession({}));

    const exit = await Effect.runPromiseExit(
      taskReadEffect(validChatroomId, validOptions).pipe(Effect.provide(layer))
    );

    const error = errorOf(exit as never);
    expect(error?._tag).toBe('GatewayFailed');
    if (error?._tag === 'GatewayFailed') {
      expect(error.cause.message).toBe(
        'CLI gateway unavailable. Start the Chatroom daemon and retry. connect ECONNREFUSED'
      );
    }
    expect(backend.mutation).not.toHaveBeenCalled();
  });

  test('maps a daemon-side rejection to a backend failure with its message', async () => {
    const backend = makeTestBackend({ placed: true });
    const gateway = makeGateway(async () => {
      throw new LocalDaemonServerError({ message: `Task is assigned to planner, not builder` });
    });
    const layer = Layer.mergeAll(backend.layer, gateway.layer, makeTestSession({}));

    const exit = await Effect.runPromiseExit(
      taskReadEffect(validChatroomId, validOptions).pipe(Effect.provide(layer))
    );

    const error = errorOf(exit as never);
    expect(error?._tag).toBe('MutationFailed');
    if (error?._tag === 'MutationFailed') {
      expect(error.cause.message).toBe('Task is assigned to planner, not builder');
    }
  });

  test('defaults to the main invocation', async () => {
    const backend = makeTestBackend({ placed: true });
    const gateway = makeGateway(async () => ({
      ...gatewayResult,
      attachedBacklogItems: [{ id: 'item-1', content: 'Backlog', status: 'pending' }],
    }));
    const layer = Layer.mergeAll(backend.layer, gateway.layer, makeTestSession({}));

    await Effect.runPromise(
      taskReadEffect(validChatroomId, validOptions).pipe(Effect.provide(layer))
    );

    const printed = vi.mocked(console.log).mock.calls[0]?.[0] as string;
    expect(printed).toContain('chatroom backlog mark-for-review');
  });

  test.each(['chatroom', 'bun run src/index.ts'])(
    'preserves message session context through %s',
    async (cli) => {
      const backend = makeTestBackend({ placed: true });
      const gateway = makeGateway(async () => ({
        ...gatewayResult,
        content: 'Resume',
        attachedMessages: [
          { _id: 'old', content: 'Earlier', senderRole: 'prime', sessionId: 'old-marker' },
          { _id: 'before', content: 'Before', senderRole: 'user', sessionId: null },
          { _id: 'legacy', content: 'Legacy', senderRole: 'user' },
        ],
      }));
      const layer = Layer.mergeAll(backend.layer, gateway.layer, makeTestSession({}));
      await Effect.runPromise(
        taskReadEffect(validChatroomId, { ...validOptions, cli }).pipe(Effect.provide(layer))
      );
      const output = vi
        .mocked(console.log)
        .mock.calls.map((call) => call.join(' '))
        .join('\n');
      expect(output).toContain('message-id="old" session-id="old-marker"');
      expect(output).toContain(
        `${cli} messages download-complete --chatroom-id="${validChatroomId}" --role="builder" --session-id="old-marker"`
      );
      expect(output.match(/messages download-complete/g)).toHaveLength(1);
      expect(output).toContain('This message predates the first New Session marker.');
      expect(output).toContain('Conversation session context is unavailable.');
      expect(output).not.toContain('--max-messages');
    }
  );

  test('fails with NotAuthenticated when session ID is null', async () => {
    const backend = makeTestBackend({ placed: true });
    const gateway = makeGateway(async () => gatewayResult);
    const testLayer = Layer.mergeAll(
      backend.layer,
      gateway.layer,
      makeTestSession({
        sessionId: null,
        convexUrl: 'https://test.convex.cloud',
        otherUrls: ['https://prod.convex.cloud'],
      })
    );

    const exit = await Effect.runPromiseExit(
      taskReadEffect(validChatroomId, validOptions).pipe(Effect.provide(testLayer))
    );

    expect(exit._tag).toBe('Failure');
    const error = errorOf(exit as never);
    expect(error?._tag).toBe('NotAuthenticated');
    if (error?._tag === 'NotAuthenticated') {
      expect(error.convexUrl).toBe('https://test.convex.cloud');
      expect(error.otherUrls).toEqual(['https://prod.convex.cloud']);
    }
    expect(backend.query).not.toHaveBeenCalled();
  });

  test('fails with InvalidChatroomId when ID is too short', async () => {
    const shortId = 'short123'; // Less than 20 chars
    const backend = makeTestBackend({ placed: true });
    const gateway = makeGateway(async () => gatewayResult);
    const testLayer = Layer.mergeAll(
      backend.layer,
      gateway.layer,
      makeTestSession({ sessionId: 'test-session' })
    );

    const exit = await Effect.runPromiseExit(
      taskReadEffect(shortId, validOptions).pipe(Effect.provide(testLayer))
    );

    expect(exit._tag).toBe('Failure');
    const error = errorOf(exit as never);
    expect(error?._tag).toBe('InvalidChatroomId');
    if (error?._tag === 'InvalidChatroomId') {
      expect(error.id).toBe(shortId);
    }
  });

  test('fails with InvalidTaskId when task ID is too short', async () => {
    const shortTaskId = 'short'; // Less than 20 chars
    const backend = makeTestBackend({ placed: true });
    const gateway = makeGateway(async () => gatewayResult);
    const testLayer = Layer.mergeAll(
      backend.layer,
      gateway.layer,
      makeTestSession({ sessionId: 'test-session' })
    );

    const exit = await Effect.runPromiseExit(
      taskReadEffect(validChatroomId, { ...validOptions, taskId: shortTaskId }).pipe(
        Effect.provide(testLayer)
      )
    );

    expect(exit._tag).toBe('Failure');
    const error = errorOf(exit as never);
    expect(error?._tag).toBe('InvalidTaskId');
    if (error?._tag === 'InvalidTaskId') {
      expect(error.id).toBe(shortTaskId);
    }
  });

  test('fails with MutationFailed when the backend mutation throws', async () => {
    const backend = makeTestBackend({
      placed: false,
      mutationResponse: new Error('Task not found'),
    });
    const gateway = makeGateway(async () => gatewayResult);
    const testLayer = Layer.mergeAll(
      backend.layer,
      gateway.layer,
      makeTestSession({ sessionId: 'test-session' })
    );

    const exit = await Effect.runPromiseExit(
      taskReadEffect(validChatroomId, validOptions).pipe(Effect.provide(testLayer))
    );

    expect(exit._tag).toBe('Failure');
    const error = errorOf(exit as never);
    expect(error?._tag).toBe('MutationFailed');
    if (error?._tag === 'MutationFailed') {
      expect(error.cause.message).toBe('Task not found');
    }
  });

  test('fails with MutationFailed when the placement query fails', async () => {
    const backend = makeTestBackend({
      placed: false,
      queryError: new Error('network down'),
    });
    const gateway = makeGateway(async () => gatewayResult);
    const testLayer = Layer.mergeAll(
      backend.layer,
      gateway.layer,
      makeTestSession({ sessionId: 'test-session' })
    );

    const exit = await Effect.runPromiseExit(
      taskReadEffect(validChatroomId, validOptions).pipe(Effect.provide(testLayer))
    );

    expect(exit._tag).toBe('Failure');
    const error = errorOf(exit as never);
    expect(error?._tag).toBe('MutationFailed');
    if (error?._tag === 'MutationFailed') {
      expect(error.cause.message).toBe('network down');
    }
    expect(gateway.spy).not.toHaveBeenCalled();
  });
});
