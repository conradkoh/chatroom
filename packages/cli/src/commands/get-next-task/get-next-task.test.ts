/**
 * get-next-task Effect Pipeline Tests
 *
 * Tests the pure Effect pipeline (getNextTaskEffect) using test layers.
 * Covers typed error handling and business logic without real network calls
 * or process.exit.
 */

import { getFunctionName } from 'convex/server';
import type { SessionId } from 'convex-helpers/server/sessions';
import type { Exit } from 'effect';
import { Cause, Effect, Layer } from 'effect';
import { describe, expect, test, vi, type Mock } from 'vitest';

import { GetNextTaskSessionService } from './get-next-task-session-service.js';
import { getNextTaskEffect, type GetNextTaskError } from './index.js';
import { BackendService, SessionService } from '../../infrastructure/services/index.js';

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------

vi.mock('../../infrastructure/convex/client.js', () => ({
  getConvexUrl: vi.fn().mockReturnValue('http://localhost:3210'),
  getConvexClient: vi.fn().mockResolvedValue({ mutation: vi.fn(), query: vi.fn() }),
}));

vi.mock('../../infrastructure/machine/index.js', () => ({
  getMachineId: vi.fn().mockResolvedValue('machine-abc123'),
}));

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

type QueryResponse = Record<string, unknown> | null | unknown[];

/** Create a test BackendService with configurable per-call responses. */
function makeTestBackend(opts: {
  queryResponses?: (QueryResponse | Error)[] | undefined;
  mutationResponse?: Record<string, unknown> | undefined | Error;
}) {
  let queryCallCount = 0;
  const queryResponses = opts.queryResponses ?? [];

  return Layer.succeed(BackendService, {
    query: (_endpoint: unknown, _args: unknown) => {
      const response = queryResponses[queryCallCount++];
      if (response === undefined) {
        return Effect.succeed(null) as any;
      }
      if (response instanceof Error) {
        return Effect.fail(response) as any;
      }
      return Effect.succeed(response) as any;
    },
    mutation: (_endpoint: unknown, _args: unknown) => {
      const response = opts.mutationResponse;
      if (response instanceof Error) {
        return Effect.fail(response) as any;
      }
      return Effect.succeed(response ?? undefined) as any;
    },
    action: () => Effect.die('action not implemented in test backend') as any,
  });
}

/** Create a test SessionService with configurable auth state. */
function makeTestSessionService(opts: {
  sessionId?: SessionId | null | undefined;
  convexUrl?: string | undefined;
  otherUrls?: string[] | undefined;
}) {
  return Layer.succeed(SessionService, {
    getSessionId: () => Effect.succeed(opts.sessionId ?? null),
    getConvexUrl: () => Effect.succeed(opts.convexUrl ?? 'http://localhost:3210'),
    getOtherSessionUrls: () => Effect.succeed(opts.otherUrls ?? []),
  });
}

/** Create a test GetNextTaskSessionService with a controllable start() mock. */
function makeTestSessionFactory(opts: { startFn?: (() => Promise<void>) | undefined } = {}) {
  const mockStart = vi.fn().mockImplementation(opts.startFn ?? (() => Promise.resolve(undefined)));
  const mockCreateSession = vi.fn().mockReturnValue({ start: mockStart });
  const layer = Layer.succeed(GetNextTaskSessionService, {
    createSession: mockCreateSession as any,
  });
  return { layer, mockStart, mockCreateSession };
}

/** Extract a typed failure value from an Effect Exit. */
function extractError<E>(exit: Exit.Exit<unknown, E>): E | null {
  if (exit._tag !== 'Failure') return null;
  const option = Cause.findErrorOption(exit.cause);
  return option._tag === 'Some' ? option.value : null;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const VALID_CHATROOM_ID = 'jx750h696te75x67z5q6cbwkph7zvm2x'; // 32 chars, valid
const VALID_CHATROOM = { _id: VALID_CHATROOM_ID, teamName: 'Test Team' };
const VALID_SESSION_ID = 'session-test-123' as unknown as SessionId;

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('getNextTaskEffect', () => {
  test('fails with NotAuthenticated when no session ID', async () => {
    const sessionLayer = makeTestSessionService({ sessionId: null });
    const backendLayer = makeTestBackend({});
    const { layer: factoryLayer } = makeTestSessionFactory();
    const testLayer = Layer.mergeAll(backendLayer, sessionLayer, factoryLayer);

    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const exit = await Effect.runPromiseExit(
      getNextTaskEffect(VALID_CHATROOM_ID, { role: 'builder', silent: true }).pipe(
        Effect.provide(testLayer)
      )
    );

    consoleSpy.mockRestore();
    expect(exit._tag).toBe('Failure');
    const err = extractError<GetNextTaskError>(exit as any);
    expect(err?._tag).toBe('NotAuthenticated');
  });

  test('logs other session URLs when not authenticated', async () => {
    const otherUrls = ['https://other-project.convex.cloud'];
    const sessionLayer = makeTestSessionService({ sessionId: null, otherUrls });
    const backendLayer = makeTestBackend({});
    const { layer: factoryLayer } = makeTestSessionFactory();
    const testLayer = Layer.mergeAll(backendLayer, sessionLayer, factoryLayer);

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const exit = await Effect.runPromiseExit(
      getNextTaskEffect(VALID_CHATROOM_ID, { role: 'builder', silent: true }).pipe(
        Effect.provide(testLayer)
      )
    );

    const output = errorSpy.mock.calls.map((c) => c.join(' ')).join('\n');
    errorSpy.mockRestore();
    expect(exit._tag).toBe('Failure');
    const err = extractError<GetNextTaskError>(exit as any);
    expect(err?._tag).toBe('NotAuthenticated');
    expect(output).toContain(otherUrls[0]);
  });

  test('fails with NotAuthorized when chatroom ID is too short (< 20 chars)', async () => {
    const sessionLayer = makeTestSessionService({ sessionId: VALID_SESSION_ID });
    const backendLayer = makeTestBackend({});
    const { layer: factoryLayer } = makeTestSessionFactory();
    const testLayer = Layer.mergeAll(backendLayer, sessionLayer, factoryLayer);

    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const exit = await Effect.runPromiseExit(
      getNextTaskEffect('shortid', { role: 'builder', silent: true }).pipe(
        Effect.provide(testLayer)
      )
    );

    consoleSpy.mockRestore();
    expect(exit._tag).toBe('Failure');
    const err = extractError<GetNextTaskError>(exit as any);
    expect(err?._tag).toBe('NotAuthorized');
    if (err?._tag === 'NotAuthorized') {
      expect(err.cause.message).toContain('Invalid chatroom ID format');
    }
  });

  test('fails with NotAuthorized when chatroom ID contains invalid characters', async () => {
    const sessionLayer = makeTestSessionService({ sessionId: VALID_SESSION_ID });
    const backendLayer = makeTestBackend({});
    const { layer: factoryLayer } = makeTestSessionFactory();
    const testLayer = Layer.mergeAll(backendLayer, sessionLayer, factoryLayer);

    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    // 27 chars (>20) but contains '!' which is invalid
    const exit = await Effect.runPromiseExit(
      getNextTaskEffect('jx750h696te75x67z5q6cbwk!!!', { role: 'builder', silent: true }).pipe(
        Effect.provide(testLayer)
      )
    );

    consoleSpy.mockRestore();
    expect(exit._tag).toBe('Failure');
    const err = extractError<GetNextTaskError>(exit as any);
    expect(err?._tag).toBe('NotAuthorized');
    if (err?._tag === 'NotAuthorized') {
      expect(err.cause.message).toContain('Invalid chatroom ID characters');
    }
  });

  test('fails with NotAuthorized when chatroom is not found (null response)', async () => {
    const sessionLayer = makeTestSessionService({ sessionId: VALID_SESSION_ID });
    const backendLayer = makeTestBackend({
      queryResponses: [null], // chatrooms.get returns null
    });
    const { layer: factoryLayer } = makeTestSessionFactory();
    const testLayer = Layer.mergeAll(backendLayer, sessionLayer, factoryLayer);

    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const exit = await Effect.runPromiseExit(
      getNextTaskEffect(VALID_CHATROOM_ID, { role: 'builder', silent: true }).pipe(
        Effect.provide(testLayer)
      )
    );

    consoleSpy.mockRestore();
    expect(exit._tag).toBe('Failure');
    const err = extractError<GetNextTaskError>(exit as any);
    expect(err?._tag).toBe('NotAuthorized');
    if (err?._tag === 'NotAuthorized') {
      expect(err.cause.message).toContain('Chatroom not found');
    }
  });

  test('fails with NotAuthorized when chatroom query throws', async () => {
    const sessionLayer = makeTestSessionService({ sessionId: VALID_SESSION_ID });
    const backendLayer = makeTestBackend({
      queryResponses: [new Error('Access denied')], // chatrooms.get throws
    });
    const { layer: factoryLayer } = makeTestSessionFactory();
    const testLayer = Layer.mergeAll(backendLayer, sessionLayer, factoryLayer);

    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const exit = await Effect.runPromiseExit(
      getNextTaskEffect(VALID_CHATROOM_ID, { role: 'builder', silent: true }).pipe(
        Effect.provide(testLayer)
      )
    );

    consoleSpy.mockRestore();
    expect(exit._tag).toBe('Failure');
    const err = extractError<GetNextTaskError>(exit as any);
    expect(err?._tag).toBe('NotAuthorized');
    if (err?._tag === 'NotAuthorized') {
      expect(err.cause.message).toBe('Access denied');
    }
  });

  test('fails with JoinFailed when participants.join mutation throws', async () => {
    const sessionLayer = makeTestSessionService({ sessionId: VALID_SESSION_ID });
    const backendLayer = makeTestBackend({
      queryResponses: [VALID_CHATROOM, []], // chatrooms.get, machines.getTeamAgentConfigs
      mutationResponse: new Error('Join rejected'),
    });
    const { layer: factoryLayer } = makeTestSessionFactory();
    const testLayer = Layer.mergeAll(backendLayer, sessionLayer, factoryLayer);

    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const exit = await Effect.runPromiseExit(
      getNextTaskEffect(VALID_CHATROOM_ID, { role: 'builder', silent: true }).pipe(
        Effect.provide(testLayer)
      )
    );

    consoleSpy.mockRestore();
    expect(exit._tag).toBe('Failure');
    const err = extractError<GetNextTaskError>(exit as any);
    expect(err?._tag).toBe('JoinFailed');
    if (err?._tag === 'JoinFailed') {
      expect(err.cause.message).toBe('Join rejected');
    }
  });

  test('fails with SessionFailed when session.start() throws', async () => {
    const sessionLayer = makeTestSessionService({ sessionId: VALID_SESSION_ID });
    const backendLayer = makeTestBackend({
      // chatrooms.get, getTeamAgentConfigs, getInitPrompt
      queryResponses: [VALID_CHATROOM, [], null],
      mutationResponse: undefined,
    });
    const { layer: factoryLayer } = makeTestSessionFactory({
      startFn: () => Promise.reject(new Error('WebSocket disconnected')),
    });
    const testLayer = Layer.mergeAll(backendLayer, sessionLayer, factoryLayer);

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const exit = await Effect.runPromiseExit(
      getNextTaskEffect(VALID_CHATROOM_ID, { role: 'builder', silent: true }).pipe(
        Effect.provide(testLayer)
      )
    );

    logSpy.mockRestore();
    expect(exit._tag).toBe('Failure');
    const err = extractError<GetNextTaskError>(exit as any);
    expect(err?._tag).toBe('SessionFailed');
    if (err?._tag === 'SessionFailed') {
      expect(err.cause.message).toBe('WebSocket disconnected');
    }
  });

  test('succeeds when all pre-flight passes and session.start() resolves', async () => {
    const sessionLayer = makeTestSessionService({ sessionId: VALID_SESSION_ID });
    const backendLayer = makeTestBackend({
      queryResponses: [VALID_CHATROOM, [], null],
      mutationResponse: undefined,
    });
    const { layer: factoryLayer, mockStart } = makeTestSessionFactory();
    const testLayer = Layer.mergeAll(backendLayer, sessionLayer, factoryLayer);

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const exit = await Effect.runPromiseExit(
      getNextTaskEffect(VALID_CHATROOM_ID, { role: 'builder', silent: true }).pipe(
        Effect.provide(testLayer)
      )
    );

    logSpy.mockRestore();
    expect(exit._tag).toBe('Success');
    expect(mockStart).toHaveBeenCalledOnce();
  });

  test('passes the saved agent type to participants.join', async () => {
    const sessionLayer = makeTestSessionService({ sessionId: VALID_SESSION_ID });

    const joinArgsSpy = vi.fn();
    let queryCallCount = 0;

    const backendLayer = Layer.succeed(BackendService, {
      query: (_endpoint: unknown, _args: unknown) => {
        queryCallCount++;
        if (queryCallCount === 1) return Effect.succeed(VALID_CHATROOM) as any;
        if (queryCallCount === 2)
          return Effect.succeed({ role: 'builder', agentType: 'remote' }) as any;
        return Effect.succeed(null) as any; // getInitPrompt
      },
      mutation: (_endpoint: unknown, args: unknown) => {
        joinArgsSpy(args);
        return Effect.succeed(undefined) as any;
      },
      action: () => Effect.die('action not supported') as any,
    });

    const { layer: factoryLayer } = makeTestSessionFactory();
    const testLayer = Layer.mergeAll(backendLayer, sessionLayer, factoryLayer);

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const exit = await Effect.runPromiseExit(
      getNextTaskEffect(VALID_CHATROOM_ID, { role: 'builder', silent: true }).pipe(
        Effect.provide(testLayer)
      )
    );

    logSpy.mockRestore();
    expect(exit._tag).toBe('Success');
    expect(joinArgsSpy).toHaveBeenCalledOnce();
    const joinArgs = joinArgsSpy.mock.calls[0][0] as Record<string, unknown>;
    expect(joinArgs.agentType).toBe('remote');
  });

  test('hands the breakout invocation to the session when run on the breakout surface', async () => {
    const sessionLayer = makeTestSessionService({ sessionId: VALID_SESSION_ID });
    const backendLayer = makeTestBackend({
      queryResponses: [VALID_CHATROOM, [], null],
      mutationResponse: undefined,
    });
    const { layer: factoryLayer, mockCreateSession } = makeTestSessionFactory();
    const testLayer = Layer.mergeAll(backendLayer, sessionLayer, factoryLayer);

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const exit = await Effect.runPromiseExit(
      getNextTaskEffect(VALID_CHATROOM_ID, {
        role: 'builder',
        silent: true,
        surface: 'breakout',
      }).pipe(Effect.provide(testLayer))
    );

    logSpy.mockRestore();
    expect(exit._tag).toBe('Success');
    expect(mockCreateSession).toHaveBeenCalledWith(
      expect.objectContaining({ cli: 'chatroom breakout' })
    );
  });

  test('keeps the env-prefixed main invocation when no surface is given', async () => {
    const sessionLayer = makeTestSessionService({ sessionId: VALID_SESSION_ID });
    const backendLayer = makeTestBackend({
      queryResponses: [VALID_CHATROOM, [], null],
      mutationResponse: undefined,
    });
    const { layer: factoryLayer, mockCreateSession } = makeTestSessionFactory();
    const testLayer = Layer.mergeAll(backendLayer, sessionLayer, factoryLayer);

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const exit = await Effect.runPromiseExit(
      getNextTaskEffect(VALID_CHATROOM_ID, { role: 'builder', silent: true }).pipe(
        Effect.provide(testLayer)
      )
    );

    logSpy.mockRestore();
    expect(exit._tag).toBe('Success');
    expect(mockCreateSession).toHaveBeenCalledWith(
      expect.objectContaining({ cli: expect.stringMatching(/CHATROOM_CONVEX_URL=.*chatroom$/) })
    );
  });
});

// ---------------------------------------------------------------------------
// Prompt record capture
// ---------------------------------------------------------------------------

describe('prompt record capture', () => {
  async function captureMutationMock() {
    const { getConvexClient } = await import('../../infrastructure/convex/client.js');
    const client = await (getConvexClient as unknown as () => Promise<{ mutation: Mock }>)();
    const mutation = client.mutation as unknown as Mock;
    mutation.mockReset();
    return mutation;
  }

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function endpointName(endpoint: unknown): string {
    return getFunctionName(endpoint as Parameters<typeof getFunctionName>[0]);
  }

  function runEffect(
    initResponse: QueryResponse | Error,
    mutation: Mock,
    setupMutation?: (mutation: Mock) => void
  ) {
    vi.clearAllMocks();
    const sessionLayer = makeTestSessionService({ sessionId: VALID_SESSION_ID });
    const backendLayer = makeTestBackend({
      queryResponses: [VALID_CHATROOM, [], initResponse],
      mutationResponse: undefined,
    });
    const { layer: factoryLayer, mockCreateSession } = makeTestSessionFactory();
    const testLayer = Layer.mergeAll(backendLayer, sessionLayer, factoryLayer);
    mutation.mockResolvedValue(undefined);
    setupMutation?.(mutation);

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const run = Effect.runPromiseExit(
      getNextTaskEffect(VALID_CHATROOM_ID, { role: 'builder', silent: true }).pipe(
        Effect.provide(testLayer)
      )
    );

    return { run, mockCreateSession, logSpy, errorSpy, warnSpy };
  }

  test('prints then captures the combined init prompt', async () => {
    const mutation = await captureMutationMock();
    const { run, mockCreateSession, logSpy } = runEffect(
      { prompt: 'INIT PROMPT TEXT', hasSystemPromptControl: false, promptSnapshotsEnabled: true },
      mutation
    );

    const exit = await run;
    expect(exit._tag).toBe('Success');

    expect(logSpy).toHaveBeenCalledWith('INIT PROMPT TEXT');
    expect(mutation).toHaveBeenCalledOnce();

    const [endpoint, args] = mutation.mock.calls[0] as [unknown, Record<string, unknown>];
    expect(endpointName(endpoint)).toBe('promptRecords:writeSystemPrompt');
    expect(args).toEqual({
      sessionId: VALID_SESSION_ID,
      chatroomId: VALID_CHATROOM_ID,
      role: 'builder',
      body: { kind: 'combined_init', text: 'INIT PROMPT TEXT' },
      observedAt: expect.any(Number),
      systemKey: expect.stringMatching(UUID_RE),
    });
    expect(args).not.toHaveProperty('harness');

    expect(mockCreateSession).toHaveBeenCalledWith(
      expect.objectContaining({ systemPromptKey: args.systemKey })
    );
  });

  test('records an explicit none when the remote owns the system prompt', async () => {
    const mutation = await captureMutationMock();
    const { run, mockCreateSession, logSpy } = runEffect(
      { prompt: 'REMOTE OWNS IT', hasSystemPromptControl: true, promptSnapshotsEnabled: true },
      mutation
    );

    const exit = await run;
    expect(exit._tag).toBe('Success');

    expect(mutation).toHaveBeenCalledOnce();
    const [endpoint, args] = mutation.mock.calls[0] as [unknown, Record<string, unknown>];
    expect(endpointName(endpoint)).toBe('promptRecords:writeSystemPrompt');
    expect(args.body).toEqual({ kind: 'none' });
    expect(args.systemKey).toEqual(expect.stringMatching(UUID_RE));
    expect(mockCreateSession).toHaveBeenCalledWith(
      expect.objectContaining({ systemPromptKey: args.systemKey })
    );

    const output = logSpy.mock.calls.map((call) => String(call[0])).join('\n');
    expect(output).not.toContain('AGENT INITIALIZATION PROMPT');
  });

  test('records nothing when the init query fails', async () => {
    const mutation = await captureMutationMock();
    const { run, mockCreateSession } = runEffect(new Error('init unavailable'), mutation);

    const exit = await run;
    expect(exit._tag).toBe('Success');

    expect(mutation).not.toHaveBeenCalled();
    expect(mockCreateSession.mock.calls[0][0]).not.toHaveProperty('systemPromptKey');
  });

  test('records nothing when capture is not advertised', async () => {
    const mutation = await captureMutationMock();
    const { run, mockCreateSession } = runEffect(
      { prompt: 'INIT PROMPT TEXT', hasSystemPromptControl: false },
      mutation
    );

    const exit = await run;
    expect(exit._tag).toBe('Success');

    expect(mutation).not.toHaveBeenCalled();
    expect(mockCreateSession.mock.calls[0][0]).not.toHaveProperty('systemPromptKey');
  });

  test('records nothing when the query reports no prompt and no control', async () => {
    const mutation = await captureMutationMock();
    const { run, mockCreateSession } = runEffect({ promptSnapshotsEnabled: true }, mutation);

    const exit = await run;
    expect(exit._tag).toBe('Success');

    expect(mutation).not.toHaveBeenCalled();
    expect(mockCreateSession.mock.calls[0][0]).not.toHaveProperty('systemPromptKey');
  });

  test('a capture failure after printing changes neither stdout nor the exit code', async () => {
    const mutation = await captureMutationMock();
    const { run, logSpy, errorSpy, warnSpy } = runEffect(
      { prompt: 'INIT PROMPT TEXT', hasSystemPromptControl: false, promptSnapshotsEnabled: true },
      mutation,
      (m) => m.mockRejectedValue(new Error('capture endpoint down'))
    );

    const exit = await run;
    expect(exit._tag).toBe('Success');
    expect(logSpy).toHaveBeenCalledWith('INIT PROMPT TEXT');

    for (const spy of [errorSpy, warnSpy]) {
      for (const call of spy.mock.calls) {
        expect(
          call.some((arg) => typeof arg === 'string' && arg.includes('INIT PROMPT TEXT'))
        ).toBe(false);
      }
    }
  });
});
