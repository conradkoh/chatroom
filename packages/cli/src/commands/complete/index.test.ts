/**
 * chatroom complete — Unit Tests
 *
 * Drives the command with injected backend/session deps so the Effect pipeline
 * and error mapping run for real; only the Convex ports and the process/console
 * sinks are substituted.
 */

import { ConvexError } from 'convex/values';
import type { SessionId } from 'convex-helpers/server/sessions';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { completeChatroom } from './index';
import { api } from '../../api';
import type { ConvexCommandDeps } from '../../infrastructure/deps/create-convex-command-deps.js';

const TEST_CHATROOM_ID = 'test_chatroom_id_12345678';
const TEST_SESSION_ID = 'test-session-id';

function completeResult(cleanup: 'requested' | 'finished' | null) {
  return { success: true, disabledPromptCount: 0, cleanup };
}

function createMockDeps(
  mutationImpl: (endpoint: unknown, args: unknown) => Promise<unknown> = async () =>
    completeResult('requested'),
  sessionId: string | null = TEST_SESSION_ID
): ConvexCommandDeps {
  return {
    backend: {
      mutation: vi.fn(mutationImpl),
      query: vi.fn().mockResolvedValue(null),
    },
    session: {
      getSessionId: vi.fn().mockResolvedValue(sessionId as SessionId | null),
      getConvexUrl: vi.fn().mockReturnValue('http://test:3210'),
      getOtherSessionUrls: vi.fn().mockResolvedValue([]),
    },
  };
}

let exitSpy: ReturnType<typeof vi.spyOn>;
let logSpy: ReturnType<typeof vi.spyOn>;
let errorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

function stdout(): string {
  return logSpy.mock.calls.map((call: unknown[]) => call.join(' ')).join('\n');
}

function stderr(): string {
  return errorSpy.mock.calls.map((call: unknown[]) => call.join(' ')).join('\n');
}

describe('completeChatroom', () => {
  test('sends ephemeralOnly and prints the chatroom id with the cleanup state', async () => {
    const deps = createMockDeps();

    await completeChatroom(TEST_CHATROOM_ID, { role: 'builder' }, deps);

    expect(exitSpy).not.toHaveBeenCalled();
    expect(deps.backend.mutation).toHaveBeenCalledTimes(1);
    expect(deps.backend.mutation).toHaveBeenCalledWith(api.chatrooms.complete, {
      sessionId: TEST_SESSION_ID,
      chatroomId: TEST_CHATROOM_ID,
      ephemeralOnly: true,
    });
    expect(stdout()).toBe(
      `✅ Chatroom ${TEST_CHATROOM_ID} is complete. Workspace cleanup: requested.`
    );
  });

  test('prints the finished cleanup state', async () => {
    const deps = createMockDeps(async () => completeResult('finished'));

    await completeChatroom(TEST_CHATROOM_ID, { role: 'builder' }, deps);

    expect(exitSpy).not.toHaveBeenCalled();
    expect(stdout()).toBe(
      `✅ Chatroom ${TEST_CHATROOM_ID} is complete. Workspace cleanup: finished.`
    );
  });

  test('prints one repeat line when cleanup is null', async () => {
    const deps = createMockDeps(async () => completeResult(null));

    await completeChatroom(TEST_CHATROOM_ID, { role: 'builder' }, deps);

    expect(exitSpy).not.toHaveBeenCalled();
    expect(stdout()).toBe(`✅ Chatroom ${TEST_CHATROOM_ID} is already complete. No changes made.`);
  });

  test('prints the ephemeral-only line and exits 1 on CHATROOM_NOT_EPHEMERAL', async () => {
    const deps = createMockDeps(async () => {
      throw new ConvexError({
        code: 'CHATROOM_NOT_EPHEMERAL',
        message: 'The chatroom is not ephemeral',
      });
    });

    await completeChatroom(TEST_CHATROOM_ID, { role: 'builder' }, deps);

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(stdout()).toBe('');
    expect(stderr()).toContain(
      `❌ This command completes an ephemeral chatroom only. Chatroom ${TEST_CHATROOM_ID} is not ephemeral.`
    );
    expect(stderr()).not.toContain('The chatroom is not ephemeral');
  });

  test('prints the backend message and exits 1 on CONFLICT', async () => {
    const deps = createMockDeps(async () => {
      throw new ConvexError({
        code: 'CONFLICT',
        message: 'A cleanup is already in progress for this chatroom',
      });
    });

    await completeChatroom(TEST_CHATROOM_ID, { role: 'builder' }, deps);

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(stdout()).toBe('');
    expect(stderr()).toContain('❌ A cleanup is already in progress for this chatroom');
    expect(stderr()).not.toContain('ephemeral chatroom only');
  });

  test.each([
    ['ACCESS_DENIED', 'Access denied: You do not own this chatroom'],
    ['AUTH_FAILED', 'Authentication failed: Session expired'],
  ])('prints the backend message and exits 1 on %s', async (code, message) => {
    const deps = createMockDeps(async () => {
      throw new ConvexError({ code, message });
    });

    await completeChatroom(TEST_CHATROOM_ID, { role: 'builder' }, deps);

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(stdout()).toBe('');
    expect(stderr()).toContain(`❌ ${message}`);
  });

  test('fails before the backend call when signed out', async () => {
    const deps = createMockDeps(async () => completeResult('requested'), null);

    await completeChatroom(TEST_CHATROOM_ID, { role: 'builder' }, deps);

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(deps.backend.mutation).not.toHaveBeenCalled();
    expect(stderr()).toContain('❌ Not authenticated');
  });
});
