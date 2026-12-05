import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useStartAgentsWithFavorites, type StartFlowPhase } from './useStartAgentsWithFavorites';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  apply: vi.fn(),
  sessionId: 'session-1' as string | null,
}));

vi.mock('convex/react', () => ({
  useConvex: () => ({ query: mocks.query }),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionId: () => [mocks.sessionId],
  useSessionMutation: () => mocks.apply,
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    agents: {
      getAgentFavoritePlan: 'agents:getAgentFavoritePlan',
      applyTopAgentFavorites: 'agents:applyTopAgentFavorites',
      requestChatroomAgentOperation: 'agents:requestChatroomAgentOperation',
    },
  },
}));

const TOKEN_A = { teamStructureId: 'trio', updatedAt: 1 };
const TOKEN_B = { teamStructureId: 'trio', updatedAt: 9 };

function offer(overrides: Record<string, unknown> = {}) {
  return {
    workspaceId: 'ws-1',
    workspaceLabel: 'laptop:/repo',
    role: 'builder',
    kind: 'change' as const,
    favourite: { agentHarness: 'opencode-sdk', model: 'gpt' },
    previous: { agentHarness: 'claude-sdk', model: 'opus' },
    expectedRequestId: 'req-1',
    ...overrides,
  };
}

function plan(offers: ReturnType<typeof offer>[] = [], activeTeam: unknown = TOKEN_A) {
  return { activeTeam, workspaceCount: 1, offers };
}

type StartInfo = {
  appliedCount: number;
  expectedTeam?: { teamStructureId: string; updatedAt: number };
  checkFailure?: 'no_session' | 'timeout' | 'error';
};
type StartAction = (info: StartInfo) => Promise<void>;

function renderFlow(
  start: StartAction = vi.fn().mockResolvedValue(undefined),
  onAttemptStart?: () => void,
  planMode?: 'start' | 'wake'
) {
  const phases: StartFlowPhase[] = [];
  const view = renderHook(() => {
    const flow = useStartAgentsWithFavorites({
      chatroomId: 'room-1',
      start,
      onAttemptStart,
      planMode,
    });
    phases.push(flow.phase);
    return flow;
  });
  return { ...view, phases, start };
}

describe('useStartAgentsWithFavorites', () => {
  beforeEach(() => {
    mocks.query.mockReset();
    mocks.apply.mockReset();
    mocks.sessionId = 'session-1';
    mocks.apply.mockResolvedValue({
      outcome: 'complete',
      appliedCount: 1,
      slots: [
        {
          workspaceId: 'ws-1',
          workspaceLabel: 'laptop:/repo',
          role: 'builder',
          outcome: 'saved',
        },
      ],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('queries nothing while idle', () => {
    const { result } = renderFlow();

    expect(result.current.phase).toBe('idle');
    expect(result.current.isBusy).toBe(false);
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('uses wake mode when requested and start mode by default', async () => {
    mocks.query.mockResolvedValue(plan([]));
    const wake = renderFlow(vi.fn().mockResolvedValue(undefined), undefined, 'wake');
    await act(async () => wake.result.current.requestStart());
    expect(mocks.query).toHaveBeenLastCalledWith('agents:getAgentFavoritePlan', {
      sessionId: 'session-1',
      chatroomId: 'room-1',
      mode: 'wake',
    });
    wake.unmount();
    mocks.query.mockClear();
    const start = renderFlow();
    await act(async () => start.result.current.requestStart());
    expect(mocks.query).toHaveBeenLastCalledWith('agents:getAgentFavoritePlan', {
      sessionId: 'session-1',
      chatroomId: 'room-1',
      mode: 'start',
    });
  });

  it('renders configure and change offers from the backend plan', async () => {
    mocks.query.mockResolvedValue(
      plan([
        offer(),
        offer({
          role: 'planner',
          kind: 'configure',
          previous: null,
          expectedRequestId: null,
          reason: {
            code: 'incomplete_saved_configuration',
            message: 'Saved launch configuration is incomplete',
          },
        }),
      ])
    );
    const { result } = renderFlow();

    await act(async () => result.current.requestStart());

    expect(result.current.phase).toBe('prompt');
    expect(result.current.dialogProps.open).toBe(true);
    expect(result.current.dialogProps.offers).toHaveLength(2);
    expect(result.current.dialogProps.offers[1].reason?.message).toBe(
      'Saved launch configuration is incomplete'
    );
    expect(mocks.query).toHaveBeenCalledWith('agents:getAgentFavoritePlan', {
      sessionId: 'session-1',
      chatroomId: 'room-1',
      mode: 'start',
    });
  });

  it('starts directly with the plan token when the plan has no offers', async () => {
    mocks.query.mockResolvedValue(plan([]));
    const { result, phases, start } = renderFlow();

    await act(async () => result.current.requestStart());

    expect(start).toHaveBeenCalledWith({ appliedCount: 0, expectedTeam: TOKEN_A });
    expect(phases).not.toContain('prompt');
    expect(mocks.apply).not.toHaveBeenCalled();
    expect(result.current.phase).toBe('idle');
  });

  it('filters candidate offers out of the start dialog', async () => {
    mocks.query.mockResolvedValue(plan([offer({ kind: 'candidate' })]));
    const { result, start } = renderFlow();

    await act(async () => result.current.requestStart());

    expect(result.current.phase).toBe('idle');
    expect(start).toHaveBeenCalledWith({ appliedCount: 0, expectedTeam: TOKEN_A });
  });

  it('starts directly with no token when the plan has no active team', async () => {
    mocks.query.mockResolvedValue(plan([], null));
    const { result, start } = renderFlow();

    await act(async () => result.current.requestStart());

    expect(start).toHaveBeenCalledWith({ appliedCount: 0 });
  });

  it('confirms only the reviewed slots with the plan token, then starts with the same token', async () => {
    mocks.query.mockResolvedValue(plan([offer(), offer({ role: 'planner', workspaceId: 'ws-2' })]));
    const { result, start } = renderFlow();
    await act(async () => result.current.requestStart());

    await act(async () => result.current.dialogProps.onUseFavourites());

    await waitFor(() =>
      expect(start).toHaveBeenCalledWith({ appliedCount: 1, expectedTeam: TOKEN_A })
    );
    expect(mocks.apply).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      mode: 'start',
      expectedTeam: TOKEN_A,
      reviewed: [
        {
          role: 'builder',
          workspaceId: 'ws-1',
          favourite: { agentHarness: 'opencode-sdk', model: 'gpt' },
          expectedRequestId: 'req-1',
        },
        {
          role: 'planner',
          workspaceId: 'ws-2',
          favourite: { agentHarness: 'opencode-sdk', model: 'gpt' },
          expectedRequestId: 'req-1',
        },
      ],
    });
  });

  it('starts with the current configuration without applying', async () => {
    mocks.query.mockResolvedValue(plan([offer()]));
    const { result, start } = renderFlow();
    await act(async () => result.current.requestStart());

    await act(async () => result.current.dialogProps.onStartWithCurrent());

    expect(start).toHaveBeenCalledWith({ appliedCount: 0, expectedTeam: TOKEN_A });
    expect(mocks.apply).not.toHaveBeenCalled();
  });

  it('does not prompt on an immediate repeat after the backend reports no offers', async () => {
    mocks.query.mockResolvedValueOnce(plan([offer()]));
    const { result, start } = renderFlow();
    await act(async () => result.current.requestStart());
    await act(async () => result.current.dialogProps.onUseFavourites());
    await waitFor(() => expect(result.current.phase).toBe('idle'));
    vi.mocked(start).mockClear();
    mocks.query.mockResolvedValueOnce(plan([]));

    await act(async () => result.current.requestStart());

    expect(result.current.phase).toBe('idle');
    expect(mocks.apply).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith({ appliedCount: 0, expectedTeam: TOKEN_A });
  });

  it('falls back to starting without a token when the plan query errors', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.query.mockRejectedValue(new Error('boom'));
    const { result, phases, start } = renderFlow();

    await act(async () => result.current.requestStart());

    expect(start).toHaveBeenCalledWith({ appliedCount: 0, checkFailure: 'error' });
    expect(phases).not.toContain('prompt');
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('falls back after 4000 ms and suppresses a late plan result', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let resolve!: (value: unknown) => void;
    mocks.query.mockReturnValue(new Promise((done) => (resolve = done)));
    const { result, start } = renderFlow();

    act(() => result.current.requestStart());
    expect(start).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(3999);
    });
    expect(start).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith({ appliedCount: 0, checkFailure: 'timeout' });

    await act(async () => resolve(plan([offer()])));
    await act(async () => {});

    expect(result.current.phase).toBe('idle');
    expect(start).toHaveBeenCalledTimes(1);
    expect(mocks.apply).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('clears the timeout on unmount', async () => {
    vi.useFakeTimers();
    let resolve!: (value: unknown) => void;
    mocks.query.mockReturnValue(new Promise((done) => (resolve = done)));
    const { result, start, unmount } = renderFlow();

    act(() => result.current.requestStart());
    unmount();
    await act(async () => resolve(plan([offer()])));
    await act(async () => {
      vi.advanceTimersByTime(4000);
    });

    expect(start).not.toHaveBeenCalled();
  });

  it('reports a missing session and sends with the current configuration', async () => {
    mocks.sessionId = null;
    const start = vi.fn().mockResolvedValue(undefined);
    const { result } = renderFlow(start);
    await act(async () => result.current.requestStart());
    expect(start).toHaveBeenCalledWith({ appliedCount: 0, checkFailure: 'no_session' });
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('enters apply-error with the applied count and starts anyway with the same token', async () => {
    mocks.query.mockResolvedValue(plan([offer(), offer({ role: 'planner', kind: 'configure' })]));
    mocks.apply.mockResolvedValue({
      outcome: 'complete',
      appliedCount: 1,
      slots: [
        {
          workspaceId: 'ws-1',
          workspaceLabel: 'laptop:/repo',
          role: 'builder',
          outcome: 'saved',
        },
        {
          workspaceId: 'ws-1',
          workspaceLabel: 'laptop:/repo',
          role: 'planner',
          outcome: 'failed',
          reason: { code: 'favourite_harness_unavailable', message: 'harness missing' },
        },
      ],
    });
    const { result, start } = renderFlow();
    await act(async () => result.current.requestStart());
    await act(async () => result.current.dialogProps.onUseFavourites());

    expect(result.current.phase).toBe('apply-error');
    expect(result.current.dialogProps.failures).toEqual([
      {
        role: 'planner',
        workspaceId: 'ws-1',
        workspaceLabel: 'laptop:/repo',
        message: 'harness missing',
      },
    ]);
    expect(start).not.toHaveBeenCalled();

    await act(async () => result.current.dialogProps.onStartAnyway());

    expect(start).toHaveBeenCalledWith({ appliedCount: 1, expectedTeam: TOKEN_A });
  });

  it('enters apply-error when the apply call throws, then allows starting anyway', async () => {
    mocks.query.mockResolvedValue(plan([offer()]));
    mocks.apply.mockRejectedValue(new Error('network down'));
    const { result, start } = renderFlow();
    await act(async () => result.current.requestStart());
    await act(async () => result.current.dialogProps.onUseFavourites());

    expect(result.current.phase).toBe('apply-error');
    expect(result.current.dialogProps.failures).toEqual([
      {
        role: 'builder',
        workspaceId: 'ws-1',
        workspaceLabel: 'laptop:/repo',
        message: 'network down',
      },
    ]);

    await act(async () => result.current.dialogProps.onStartAnyway());

    expect(start).toHaveBeenCalledWith({ appliedCount: 0, expectedTeam: TOKEN_A });
  });

  it('enters stale-team, and Recheck re-runs the plan', async () => {
    mocks.query.mockResolvedValueOnce(plan([offer()]));
    mocks.apply.mockResolvedValueOnce({ outcome: 'stale_team', activeTeam: TOKEN_B });
    const { result, start } = renderFlow();
    await act(async () => result.current.requestStart());
    await act(async () => result.current.dialogProps.onUseFavourites());

    expect(result.current.phase).toBe('stale-team');
    expect(result.current.dialogProps.open).toBe(true);

    mocks.query.mockResolvedValueOnce(plan([]));
    await act(async () => result.current.dialogProps.onRecheck());

    await waitFor(() => expect(result.current.phase).toBe('idle'));
    expect(start).toHaveBeenCalledWith({ appliedCount: 0, expectedTeam: TOKEN_A });
    expect(mocks.query).toHaveBeenCalledTimes(2);
  });

  it('calls onAttemptStart at every attempt, including recheck', async () => {
    const onAttemptStart = vi.fn();
    mocks.query.mockResolvedValueOnce(plan([offer()]));
    mocks.apply.mockResolvedValueOnce({ outcome: 'stale_team', activeTeam: TOKEN_B });
    const { result } = renderFlow(vi.fn().mockResolvedValue(undefined), onAttemptStart);
    await act(async () => result.current.requestStart());
    await act(async () => result.current.dialogProps.onUseFavourites());

    mocks.query.mockResolvedValueOnce(plan([offer()]));
    await act(async () => result.current.dialogProps.onRecheck());
    await waitFor(() => expect(result.current.phase).toBe('prompt'));

    expect(onAttemptStart).toHaveBeenCalledTimes(2);
  });

  it('ignores a second request while a check is in flight', async () => {
    let resolve!: (value: unknown) => void;
    mocks.query.mockReturnValue(new Promise((done) => (resolve = done)));
    const { result } = renderFlow();

    act(() => {
      result.current.requestStart();
      result.current.requestStart();
    });

    expect(mocks.query).toHaveBeenCalledTimes(1);
    await act(async () => resolve(plan([])));
  });

  it('cancel returns to idle without applying or starting', async () => {
    mocks.query.mockResolvedValue(plan([offer()]));
    const { result, start } = renderFlow();
    await act(async () => result.current.requestStart());

    await act(async () => result.current.dialogProps.onCancel());

    expect(result.current.phase).toBe('idle');
    expect(result.current.dialogProps.open).toBe(false);
    expect(mocks.apply).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it('ignores a late plan result after the chatroom changes', async () => {
    let resolve!: (value: unknown) => void;
    mocks.query.mockReturnValue(new Promise((done) => (resolve = done)));
    const start = vi.fn().mockResolvedValue(undefined);
    const { result, rerender } = renderHook(
      ({ chatroomId }: { chatroomId: string }) => {
        const flow = useStartAgentsWithFavorites({ chatroomId, start });
        return flow;
      },
      { initialProps: { chatroomId: 'room-1' } }
    );
    act(() => result.current.requestStart());
    rerender({ chatroomId: 'room-2' });

    await act(async () => resolve(plan([offer()])));
    await act(async () => {});

    expect(result.current.phase).toBe('idle');
    expect(mocks.apply).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it('does not start when the apply resolves after unmount', async () => {
    mocks.query.mockResolvedValue(plan([offer()]));
    let resolveApply!: (value: unknown) => void;
    mocks.apply.mockReturnValue(new Promise((done) => (resolveApply = done)));
    const { result, start, unmount } = renderFlow();
    await act(async () => result.current.requestStart());
    expect(result.current.phase).toBe('prompt');

    act(() => {
      void result.current.dialogProps.onUseFavourites();
    });
    unmount();

    await act(async () =>
      resolveApply({
        outcome: 'complete',
        appliedCount: 1,
        slots: [
          {
            workspaceId: 'ws-1',
            workspaceLabel: 'laptop:/repo',
            role: 'builder',
            outcome: 'saved',
          },
        ],
      })
    );
    await act(async () => {});

    expect(start).not.toHaveBeenCalled();
  });

  it('does not start when the apply rejects after the chatroom changes', async () => {
    mocks.query.mockResolvedValue(plan([offer()]));
    let rejectApply!: (error: unknown) => void;
    mocks.apply.mockReturnValue(new Promise((_, reject) => (rejectApply = reject)));
    const start = vi.fn().mockResolvedValue(undefined);
    const { result, rerender } = renderHook(
      ({ chatroomId }: { chatroomId: string }) => {
        const flow = useStartAgentsWithFavorites({ chatroomId, start });
        return flow;
      },
      { initialProps: { chatroomId: 'room-1' } }
    );
    await act(async () => result.current.requestStart());
    expect(result.current.phase).toBe('prompt');

    act(() => {
      void result.current.dialogProps.onUseFavourites();
    });
    rerender({ chatroomId: 'room-2' });

    await act(async () => rejectApply(new Error('network down')));
    await act(async () => {});

    expect(result.current.phase).toBe('idle');
    expect(result.current.dialogProps.failures).toEqual([]);
    expect(start).not.toHaveBeenCalled();
  });

  it('returns to idle and logs when the start action rejects', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.query.mockResolvedValue(plan([]));
    const start = vi.fn().mockRejectedValue(new Error('start failed'));
    const { result } = renderFlow(start);

    await act(async () => result.current.requestStart());

    expect(start).toHaveBeenCalledTimes(1);
    expect(result.current.phase).toBe('idle');
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });
});
