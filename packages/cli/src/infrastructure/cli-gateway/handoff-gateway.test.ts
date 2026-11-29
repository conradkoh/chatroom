import { describe, expect, it, vi } from 'vitest';

import { resolveHandoffGateway } from './handoff-gateway.js';
import type { HandoffGatewayOps } from '../../commands/handoff/deps.js';

const LOCAL: HandoffGatewayOps = { handoff: vi.fn(async () => ({ success: true })) };

describe('resolveHandoffGateway', () => {
  it('uses the local gateway in a main-room shell', () => {
    const createLocal = vi.fn(() => LOCAL);
    const createBreakout = vi.fn();

    const gateway = resolveHandoffGateway({}, { createLocal, createBreakout });

    expect(gateway).toBe(LOCAL);
    expect(createBreakout).not.toHaveBeenCalled();
  });

  it('uses the breakout client for a breakout shell that has a gateway URL', () => {
    const breakout: HandoffGatewayOps = { handoff: vi.fn(async () => ({ success: true })) };
    const createBreakout = vi.fn(() => breakout);
    const createLocal = vi.fn(() => LOCAL);

    const gateway = resolveHandoffGateway(
      {
        CHATROOM_BREAKOUT_SESSION: 'session-1',
        CHATROOM_BREAKOUT_GATEWAY_URL: 'http://host.docker.internal:41000',
      },
      { createBreakout, createLocal }
    );

    expect(gateway).toBe(breakout);
    expect(createBreakout).toHaveBeenCalledWith('http://host.docker.internal:41000');
    expect(createLocal).not.toHaveBeenCalled();
  });

  it('never falls back to the local gateway in a breakout shell without a URL', async () => {
    const createLocal = vi.fn(() => LOCAL);
    const createBreakout = vi.fn();

    const gateway = resolveHandoffGateway(
      { CHATROOM_BREAKOUT_SESSION: 'session-1' },
      { createLocal, createBreakout }
    );

    expect(createLocal).not.toHaveBeenCalled();
    expect(createBreakout).not.toHaveBeenCalled();
    await expect(
      gateway.handoff({
        sessionId: 'session-1',
        chatroomId: 'room1',
        senderRole: 'planner',
        content: 'done',
        targetRole: 'user',
      })
    ).rejects.toMatchObject({ code: 'BREAKOUT_GATEWAY_UNAVAILABLE' });
  });
});
