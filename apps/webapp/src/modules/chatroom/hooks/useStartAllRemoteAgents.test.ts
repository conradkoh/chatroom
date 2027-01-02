import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useStartAllRemoteAgents } from './useStartAllRemoteAgents';

const mocks = vi.hoisted(() => ({
  requestOperation: vi.fn(),
  onSidebarFeedback: vi.fn(),
  onPaletteFeedback: vi.fn(),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionMutation: () => mocks.requestOperation,
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    agents: {
      requestChatroomAgentOperation: 'agents:requestChatroomAgentOperation',
    },
  },
}));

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

const partialResult = {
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
    mocks.requestOperation.mockReset();
    mocks.requestOperation.mockResolvedValue(successResult);
    mocks.onSidebarFeedback.mockReset();
    mocks.onPaletteFeedback.mockReset();
  });

  describe('command palette path', () => {
    it('starts immediately and reports in the dashboard strip', async () => {
      const { result } = renderStartAll();

      await act(() => result.current.startAllFromPalette());

      expect(mocks.requestOperation).toHaveBeenCalledWith({
        chatroomId: 'room-1',
        operation: 'start',
      });
      expect(mocks.onPaletteFeedback.mock.calls[0]?.[0]).toBeNull();
      expect(mocks.onPaletteFeedback.mock.calls.at(-1)?.[0]).toBeNull();
      expect(mocks.onSidebarFeedback).not.toHaveBeenCalled();
    });

    it('reports a palette partial start through the dashboard strip', async () => {
      mocks.requestOperation.mockResolvedValue(partialResult);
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
        message: 'Failed to start agents',
      });
      expect(result.current.isBusy).toBe(false);
    });
  });

  describe('agents sidebar path', () => {
    it('starts immediately with no favourites check and reports in the panel slot', async () => {
      const { result } = renderStartAll();

      await act(() => result.current.startAllFromAgentsSidebar());

      expect(mocks.requestOperation).toHaveBeenCalledWith({
        chatroomId: 'room-1',
        operation: 'start',
      });
      expect(mocks.onSidebarFeedback.mock.calls[0]?.[0]).toBeNull();
      expect(mocks.onSidebarFeedback.mock.calls.at(-1)?.[0]).toBeNull();
      expect(mocks.onPaletteFeedback).not.toHaveBeenCalled();
    });

    it('routes a partial start to the panel slot', async () => {
      mocks.requestOperation.mockResolvedValue(partialResult);
      const { result } = renderStartAll();

      await act(() => result.current.startAllFromAgentsSidebar());

      expect(mocks.onSidebarFeedback).toHaveBeenLastCalledWith({
        tone: 'warning',
        title: 'Started 1 of 2 agents',
        items: ['planner: No favourite for this team on this machine'],
      });
      expect(mocks.onPaletteFeedback).not.toHaveBeenCalled();
    });

    it('reports a thrown start in the panel slot', async () => {
      mocks.requestOperation.mockRejectedValue(new Error('backend down'));
      const { result } = renderStartAll();

      await act(() => result.current.startAllFromAgentsSidebar());

      expect(mocks.onSidebarFeedback).toHaveBeenLastCalledWith({
        tone: 'error',
        message: 'Failed to start agents',
      });
      expect(result.current.isBusy).toBe(false);
    });
  });
});
