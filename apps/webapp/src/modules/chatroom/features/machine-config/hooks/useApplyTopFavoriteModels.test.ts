import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  useApplyTopFavoriteModels,
  type ApplyTopFavoritesTarget,
} from './useApplyTopFavoriteModels';

const mocks = vi.hoisted(() => ({
  planByWorkspace: {} as Record<string, unknown>,
  apply: vi.fn(),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionId: () => ['session-1'],
  useSessionMutation: () => mocks.apply,
}));

vi.mock('convex/react', () => ({
  useQueries: (queries: { plan?: { args?: { workspaceId?: string } } }) => {
    const workspaceId = queries.plan?.args?.workspaceId;
    return { plan: workspaceId ? mocks.planByWorkspace[workspaceId] : undefined };
  },
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    agents: {
      getAgentFavoritePlan: 'agents:getAgentFavoritePlan',
      applyTopAgentFavorites: 'agents:applyTopAgentFavorites',
    },
  },
}));

const TOKEN = { teamStructureId: 'duo', updatedAt: 4 };

function candidate(role: string, model = 'opus') {
  return {
    workspaceId: 'ws-1',
    workspaceLabel: 'm1:/repo',
    role,
    kind: 'candidate' as const,
    favourite: { agentHarness: 'claude-sdk', model },
    previous: null,
    expectedRequestId: `req-${role}`,
  };
}

function plan(offers: ReturnType<typeof candidate>[] = [], token: unknown = TOKEN) {
  return { activeTeam: token, workspaceCount: 1, offers };
}

const duoTarget: ApplyTopFavoritesTarget = {
  chatroomId: 'room-1',
  workspaceId: 'ws-1',
};

describe('useApplyTopFavoriteModels', () => {
  beforeEach(() => {
    mocks.planByWorkspace = {};
    mocks.apply.mockReset();
  });

  it('does nothing without a target', async () => {
    const { result } = renderHook(() => useApplyTopFavoriteModels(null));

    expect(result.current.topFavorites).toEqual([]);
    expect(result.current.isLoading).toBe(false);

    let applied: unknown;
    await act(async () => {
      applied = await result.current.apply();
    });

    expect(applied).toBeNull();
    expect(mocks.apply).not.toHaveBeenCalled();
  });

  it('is loading while the apply-mode plan is pending', () => {
    const { result } = renderHook(() => useApplyTopFavoriteModels(duoTarget));

    expect(result.current.isLoading).toBe(true);
    expect(result.current.topFavorites).toEqual([]);
  });

  it('maps plan candidates to role favourites and applies their reviewed offers', async () => {
    mocks.planByWorkspace['ws-1'] = plan([candidate('planner'), candidate('builder')]);
    mocks.apply.mockResolvedValue({
      outcome: 'complete',
      appliedCount: 2,
      slots: [
        {
          workspaceId: 'ws-1',
          workspaceLabel: 'm1:/repo',
          role: 'planner',
          outcome: 'restarted',
        },
        {
          workspaceId: 'ws-1',
          workspaceLabel: 'm1:/repo',
          role: 'builder',
          outcome: 'unchanged',
        },
      ],
    });

    const { result } = renderHook(() => useApplyTopFavoriteModels(duoTarget));

    expect(result.current.isLoading).toBe(false);
    expect(result.current.topFavorites).toEqual([
      { role: 'planner', entry: { agentHarness: 'claude-sdk', model: 'opus' } },
      { role: 'builder', entry: { agentHarness: 'claude-sdk', model: 'opus' } },
    ]);

    let applied: unknown;
    await act(async () => {
      applied = await result.current.apply();
    });

    expect(mocks.apply).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      mode: 'apply',
      workspaceId: 'ws-1',
      expectedTeam: TOKEN,
      reviewed: [
        {
          role: 'planner',
          workspaceId: 'ws-1',
          favourite: { agentHarness: 'claude-sdk', model: 'opus' },
          expectedRequestId: 'req-planner',
        },
        {
          role: 'builder',
          workspaceId: 'ws-1',
          favourite: { agentHarness: 'claude-sdk', model: 'opus' },
          expectedRequestId: 'req-builder',
        },
      ],
    });
    expect(applied).toEqual({
      applied: [
        {
          role: 'planner',
          entry: { agentHarness: 'claude-sdk', model: 'opus' },
          outcome: 'restarted',
        },
        {
          role: 'builder',
          entry: { agentHarness: 'claude-sdk', model: 'opus' },
          outcome: 'unchanged',
        },
      ],
      failed: [],
    });
  });

  it('maps per-slot failures with the backend reason', async () => {
    mocks.planByWorkspace['ws-1'] = plan([candidate('planner'), candidate('builder')]);
    mocks.apply.mockResolvedValue({
      outcome: 'complete',
      appliedCount: 1,
      slots: [
        {
          workspaceId: 'ws-1',
          workspaceLabel: 'm1:/repo',
          role: 'planner',
          outcome: 'failed',
          reason: { code: 'favourite_harness_unavailable', message: 'harness missing' },
        },
        {
          workspaceId: 'ws-1',
          workspaceLabel: 'm1:/repo',
          role: 'builder',
          outcome: 'saved',
        },
      ],
    });

    const { result } = renderHook(() => useApplyTopFavoriteModels(duoTarget));

    let applied: unknown;
    await act(async () => {
      applied = await result.current.apply();
    });

    expect(applied).toEqual({
      applied: [
        {
          role: 'builder',
          entry: { agentHarness: 'claude-sdk', model: 'opus' },
          outcome: 'saved',
        },
      ],
      failed: [{ role: 'planner', message: 'harness missing' }],
    });
  });

  it('reports a stale team without applying any outcome', async () => {
    mocks.planByWorkspace['ws-1'] = plan([candidate('planner')]);
    mocks.apply.mockResolvedValue({ outcome: 'stale_team', activeTeam: TOKEN });

    const { result } = renderHook(() => useApplyTopFavoriteModels(duoTarget));

    let applied: unknown;
    await act(async () => {
      applied = await result.current.apply();
    });

    expect(applied).toEqual({
      applied: [],
      failed: [
        { role: 'planner', message: 'The active team changed while you were applying. Try again.' },
      ],
    });
  });

  it('does not apply when the plan has no candidates or no active team', async () => {
    mocks.planByWorkspace['ws-1'] = plan([]);
    const { result } = renderHook(() => useApplyTopFavoriteModels(duoTarget));

    let applied: unknown;
    await act(async () => {
      applied = await result.current.apply();
    });

    expect(applied).toBeNull();
    expect(mocks.apply).not.toHaveBeenCalled();
  });

  it('exposes an unavailable apply plan and refuses to apply it', async () => {
    mocks.planByWorkspace['ws-1'] = {
      ...plan([]),
      unavailable: { code: 'inactive_workspace', message: 'The workspace is not active' },
    };

    const { result } = renderHook(() => useApplyTopFavoriteModels(duoTarget));

    expect(result.current.unavailableReason).toBe('The workspace is not active');
    expect(result.current.topFavorites).toEqual([]);

    let applied: unknown;
    await act(async () => {
      applied = await result.current.apply();
    });

    expect(applied).toBeNull();
    expect(mocks.apply).not.toHaveBeenCalled();
  });

  it('exposes an expected preview rejection instead of throwing on render', () => {
    mocks.planByWorkspace['ws-1'] = new Error(
      'Agent operation exceeded the workspace × role pair limit; nothing was changed.'
    );

    const { result } = renderHook(() => useApplyTopFavoriteModels(duoTarget));

    expect(result.current.unavailableReason).toBe(
      'Agent operation exceeded the workspace × role pair limit; nothing was changed.'
    );
    expect(result.current.topFavorites).toEqual([]);
    expect(result.current.isLoading).toBe(false);
  });

  it('guards against a second apply while one is in flight', async () => {
    mocks.planByWorkspace['ws-1'] = plan([candidate('planner')]);
    let release!: (value: unknown) => void;
    mocks.apply.mockReturnValue(new Promise((done) => (release = done)));

    const { result } = renderHook(() => useApplyTopFavoriteModels(duoTarget));

    let first: unknown;
    let second: unknown;
    act(() => {
      void result.current.apply().then((value) => {
        first = value;
      });
    });
    await act(async () => {
      second = await result.current.apply();
    });

    expect(second).toBeNull();
    expect(mocks.apply).toHaveBeenCalledTimes(1);

    await act(async () =>
      release({
        outcome: 'complete',
        appliedCount: 1,
        slots: [
          { workspaceId: 'ws-1', workspaceLabel: 'm1:/repo', role: 'planner', outcome: 'saved' },
        ],
      })
    );
    await waitFor(() => expect(result.current.isApplying).toBe(false));
    expect(first).not.toBeNull();
  });
});
