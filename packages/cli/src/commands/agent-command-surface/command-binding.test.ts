import { describe, expect, it, vi } from 'vitest';

import {
  CommandBindingError,
  createBreakoutCommandBinding,
  createMainCommandBinding,
} from './command-binding.js';

const SESSION = 'session-1';
const ROOM_A = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const ROOM_B = 'bbbbbbbbbbbbbbbbbbbbbbbb';

describe('createMainCommandBinding', () => {
  it('runs the auth gate once when no breakout session is bound', async () => {
    const maybeRequireAuth = vi.fn().mockResolvedValue(undefined);
    const binding = createMainCommandBinding({ maybeRequireAuth, env: {} });

    await binding.prepare({ chatroomId: ROOM_A, command: 'handoff' });

    expect(maybeRequireAuth).toHaveBeenCalledOnce();
  });

  it('refuses with BREAKOUT_COMMANDS_REQUIRED inside a breakout shell and names the breakout command', async () => {
    const maybeRequireAuth = vi.fn().mockResolvedValue(undefined);
    const binding = createMainCommandBinding({
      maybeRequireAuth,
      env: { CHATROOM_BREAKOUT_SESSION: SESSION, CHATROOM_BREAKOUT_CHATROOM_ID: ROOM_A },
    });

    const error = await binding.prepare({ chatroomId: ROOM_A, command: 'handoff' }).catch((e) => e);

    expect(error).toBeInstanceOf(CommandBindingError);
    expect(error.code).toBe('BREAKOUT_COMMANDS_REQUIRED');
    expect(error.message).toContain('chatroom breakout handoff');
    expect(error.message).toContain(ROOM_A);
    expect(maybeRequireAuth).not.toHaveBeenCalled();
  });

  it('has the chatroom invocation and the main surface', () => {
    const binding = createMainCommandBinding({
      maybeRequireAuth: vi.fn().mockResolvedValue(undefined),
      env: {},
    });

    expect(binding.surface).toBe('main');
    expect(binding.invocation).toBe('chatroom');
  });
});

describe('createBreakoutCommandBinding', () => {
  it('refuses with BREAKOUT_CREDENTIAL_MISSING when the session env is absent', async () => {
    const setSessionOverride = vi.fn();
    const binding = createBreakoutCommandBinding({
      env: { CHATROOM_BREAKOUT_CHATROOM_ID: ROOM_A },
      setSessionOverride,
    });

    const error = await binding.prepare({ chatroomId: ROOM_A }).catch((e) => e);

    expect(error).toBeInstanceOf(CommandBindingError);
    expect(error.code).toBe('BREAKOUT_CREDENTIAL_MISSING');
    expect(setSessionOverride).not.toHaveBeenCalled();
  });

  it('refuses with BREAKOUT_CREDENTIAL_MISSING when the room env is absent', async () => {
    const setSessionOverride = vi.fn();
    const binding = createBreakoutCommandBinding({
      env: { CHATROOM_BREAKOUT_SESSION: SESSION },
      setSessionOverride,
    });

    const error = await binding.prepare({ chatroomId: ROOM_A }).catch((e) => e);

    expect(error.code).toBe('BREAKOUT_CREDENTIAL_MISSING');
    expect(setSessionOverride).not.toHaveBeenCalled();
  });

  it('refuses with BREAKOUT_ROOM_MISMATCH when the target is another room', async () => {
    const setSessionOverride = vi.fn();
    const binding = createBreakoutCommandBinding({
      env: { CHATROOM_BREAKOUT_SESSION: SESSION, CHATROOM_BREAKOUT_CHATROOM_ID: ROOM_A },
      setSessionOverride,
    });

    const error = await binding.prepare({ chatroomId: ROOM_B }).catch((e) => e);

    expect(error).toBeInstanceOf(CommandBindingError);
    expect(error.code).toBe('BREAKOUT_ROOM_MISMATCH');
    expect(setSessionOverride).not.toHaveBeenCalled();
  });

  it('installs the bound session exactly once when the room matches', async () => {
    const setSessionOverride = vi.fn();
    const binding = createBreakoutCommandBinding({
      env: { CHATROOM_BREAKOUT_SESSION: SESSION, CHATROOM_BREAKOUT_CHATROOM_ID: ROOM_A },
      setSessionOverride,
    });

    await expect(binding.prepare({ chatroomId: ROOM_A })).resolves.toBeUndefined();

    expect(setSessionOverride).toHaveBeenCalledOnce();
    expect(setSessionOverride).toHaveBeenCalledWith(SESSION);
  });

  it('has the breakout invocation and the breakout surface', () => {
    const binding = createBreakoutCommandBinding({ env: {}, setSessionOverride: vi.fn() });

    expect(binding.surface).toBe('breakout');
    expect(binding.invocation).toBe('chatroom breakout');
  });
});
