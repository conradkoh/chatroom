import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useStartAllRemoteAgents } from './useStartAllRemoteAgents';

const mocks = vi.hoisted(() => ({
  plan: undefined as unknown,
  query: vi.fn(),
  requestOperation: vi.fn(),
  onSidebarFeedback: vi.fn(),
  onPaletteFeedback: vi.fn(),
}));

vi.mock('convex/react', () => ({
  useConvex: () => ({ query: mocks.query }),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionId: () => ['session-1'],
  useSessionMutation: () => mocks.requestOperation,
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

const TOKEN = { teamStructureId: 'trio', updatedAt: 2 };

function plan(offers: unknown[] = []) {
  return { activeTeam: TOKEN, workspaceCount: 1, offers };
}

function changeOffer() {
  return {
    workspaceId: 'ws-1',
    workspaceLabel: 'laptop:/repo',
    role: 'builder',
    kind: 'change' as const,
    favourite: { agentHarness: 'opencode-sdk', model: 'gpt' },
    previous: { agentHarness: 'claude-sdk', model: 'opus' },
    expectedRequestId: 'req-1',
  };
}

const successResult = {
  requested: [{ role: 'builder' }],
  skipped: [],
  failed: [],
  commandIds: ['cmd-1'],
  startReport: {
    outcome: 'complete',
    workspaceCount: 1,
    permanent: [
      {
        workspaceId: 'ws-1',
        workspaceLabel: 'laptop:/repo',
        role: 'builder',
        outcome: 'requested',
      },
    ],
  },
};

function renderStartAll() {
  return renderHook(() =>
    useStartAllRemoteAgents({
      chatroomId: 'room-1',
      onSidebarFeedback: mocks.onSidebarFeedback,
      onPaletteFeedback: mocks.onPaletteFeedback,
    })
  );
}

describe('useStartAllRemoteAgents', () => {
  beforeEach(() => {
    mocks.query.mockReset();
    mocks.requestOperation.mockReset();
    mocks.requestOperation.mockResolvedValue(successResult);
    mocks.onSidebarFeedback.mockReset();
    mocks.onPaletteFeedback.mockReset();
  });

  describe('command palette path', () => {
    it('starts unprompted, makes zero plan calls and reports in the dashboard strip', async () => {
      const { result } = renderStartAll();

      await act(() => result.current.startAllFromPalette());

      expect(mocks.query).not.toHaveBeenCalled();
      expect(result.current.dialogProps.open).toBe(false);
      expect(mocks.requestOperation).toHaveBeenCalledWith({
        chatroomId: 'room-1',
        operation: 'start',
      });
      expect(mocks.onPaletteFeedback.mock.calls[0]?.[0]).toBeNull();
      expect(mocks.onPaletteFeedback.mock.calls.at(-1)?.[0]).toBeNull();
      expect(mocks.onSidebarFeedback).not.toHaveBeenCalled();
    });

    it('reports a palette partial start through the dashboard strip', async () => {
      mocks.requestOperation.mockResolvedValue({
        ...successResult,
        startReport: {
          outcome: 'complete',
          workspaceCount: 1,
          permanent: [
            {
              workspaceId: 'ws-1',
              workspaceLabel: 'laptop:/repo',
              role: 'builder',
              outcome: 'requested',
            },
            {
              workspaceId: 'ws-1',
              workspaceLabel: 'laptop:/repo',
              role: 'planner',
              outcome: 'not_requested',
              reason: {
                code: 'no_favourite',
                message: 'No favourite for this team on this machine',
              },
            },
          ],
        },
      });
      const { result } = renderStartAll();

      await act(() => result.current.startAllFromPalette());

      expect(mocks.onPaletteFeedback).toHaveBeenLastCalledWith({
        tone: 'warning',
        title: 'Started 1 of 2 agents',
        items: ['planner: No favourite for this team on this machine'],
      });
      expect(mocks.onSidebarFeedback).not.toHaveBeenCalled();
    });

    it('reports a thrown start in the dashboard strip', async () => {
      mocks.requestOperation.mockRejectedValue(new Error('backend down'));
      const { result } = renderStartAll();

      await act(() => result.current.startAllFromPalette());

      expect(mocks.onPaletteFeedback).toHaveBeenLastCalledWith({
        tone: 'error',
        message: 'backend down',
      });
      expect(result.current.isBusy).toBe(false);
    });
  });

  describe('agents sidebar path', () => {
    it('clears the panel slot at attempt entry and starts with the plan token', async () => {
      mocks.query.mockResolvedValue(plan([]));
      const { result } = renderStartAll();

      act(() => result.current.requestStartAllFromAgentsSidebar());

      await waitFor(() =>
        expect(mocks.requestOperation).toHaveBeenCalledWith({
          chatroomId: 'room-1',
          operation: 'start',
          expectedTeam: TOKEN,
        })
      );
      expect(mocks.onSidebarFeedback.mock.calls[0]?.[0]).toBeNull();
      expect(mocks.onPaletteFeedback).not.toHaveBeenCalled();
      expect(result.current.dialogProps.open).toBe(false);
    });

    it('opens the dialog on offers and starts nothing until the user chooses', async () => {
      mocks.query.mockResolvedValue(plan([changeOffer()]));
      const { result } = renderStartAll();

      act(() => result.current.requestStartAllFromAgentsSidebar());

      await waitFor(() => expect(result.current.dialogProps.open).toBe(true));
      expect(result.current.dialogProps.offers).toHaveLength(1);
      expect(mocks.requestOperation).not.toHaveBeenCalled();
    });

    it('Start with current starts with the plan token and reports in the panel slot', async () => {
      mocks.query.mockResolvedValue(plan([changeOffer()]));
      const { result } = renderStartAll();
      act(() => result.current.requestStartAllFromAgentsSidebar());
      await waitFor(() => expect(result.current.dialogProps.open).toBe(true));

      act(() => result.current.dialogProps.onStartWithCurrent());

      await waitFor(() =>
        expect(mocks.requestOperation).toHaveBeenCalledWith({
          chatroomId: 'room-1',
          operation: 'start',
          expectedTeam: TOKEN,
        })
      );
      expect(mocks.onSidebarFeedback.mock.calls.at(-1)?.[0]).toBeNull();
      expect(mocks.onPaletteFeedback).not.toHaveBeenCalled();
    });

    it('routes a partial start to the panel slot', async () => {
      mocks.query.mockResolvedValue(plan([]));
      mocks.requestOperation.mockResolvedValue({
        ...successResult,
        startReport: {
          outcome: 'complete',
          workspaceCount: 1,
          permanent: [
            {
              workspaceId: 'ws-1',
              workspaceLabel: 'laptop:/repo',
              role: 'builder',
              outcome: 'requested',
            },
            {
              workspaceId: 'ws-1',
              workspaceLabel: 'laptop:/repo',
              role: 'planner',
              outcome: 'not_requested',
              reason: {
                code: 'no_favourite',
                message: 'No favourite for this team on this machine',
              },
            },
          ],
        },
      });
      const { result } = renderStartAll();

      await act(async () => result.current.requestStartAllFromAgentsSidebar());

      await waitFor(() =>
        expect(mocks.onSidebarFeedback).toHaveBeenLastCalledWith({
          tone: 'warning',
          title: 'Started 1 of 2 agents',
          items: ['planner: No favourite for this team on this machine'],
        })
      );
      expect(mocks.onPaletteFeedback).not.toHaveBeenCalled();
    });

    it('Cancel starts nothing and never calls the other reporter', async () => {
      mocks.query.mockResolvedValue(plan([changeOffer()]));
      const { result } = renderStartAll();
      act(() => result.current.requestStartAllFromAgentsSidebar());
      await waitFor(() => expect(result.current.dialogProps.open).toBe(true));

      act(() => result.current.dialogProps.onCancel());

      await waitFor(() => expect(result.current.dialogProps.open).toBe(false));
      expect(mocks.requestOperation).not.toHaveBeenCalled();
      expect(mocks.onPaletteFeedback).not.toHaveBeenCalled();
    });

    it('reports a timed-out favourites check after the start report', async () => {
      vi.useFakeTimers();
      mocks.query.mockReturnValue(new Promise(() => {}));
      const { result } = renderStartAll();
      act(() => result.current.requestStartAllFromAgentsSidebar());
      await act(async () => {
        vi.advanceTimersByTime(4000);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(mocks.onSidebarFeedback.mock.calls.at(-1)?.[0]).toMatchObject({
        tone: 'warning',
        message: 'The favourites check timed out. Agents started with their current configuration.',
      });
      vi.useRealTimers();
    });
  });
});
