import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAgentPanelDataSubscriptions } from './useAgentPanelData';

const { mockQueries } = vi.hoisted(() => ({
  mockQueries: {} as Record<string, unknown>,
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: (ref: { name: string }) => mockQueries[ref.name],
  useSessionMutation: () => vi.fn(),
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    agents: {
      getViewStatus: { name: 'agents:getViewStatus' },
      listStatus: { name: 'agents:listStatus' },
      listLastSentLaunchRequests: { name: 'agents:listLastSentLaunchRequests' },
      requestStart: { name: 'agents:requestStart' },
      requestRestart: { name: 'agents:requestRestart' },
    },
    chatrooms: {
      getTeamStructureForChatroom: { name: 'chatrooms:getTeamStructureForChatroom' },
    },
    machines: {
      listMachines: { name: 'machines:listMachines' },
      getUserMachines: { name: 'machines:getUserMachines' },
      sendCommand: { name: 'machines:sendCommand' },
    },
  },
}));

const GET_VIEW_STATUS = 'agents:getViewStatus';
const LIST_STATUS = 'agents:listStatus';
const TEAM_STRUCTURE = 'chatrooms:getTeamStructureForChatroom';

function settledQueries(): Record<string, unknown> {
  return {
    [GET_VIEW_STATUS]: { agents: [], hasHistory: false },
    [LIST_STATUS]: [],
    [TEAM_STRUCTURE]: {
      teamId: 'duo',
      teamName: 'Duo',
      entryPoint: 'builder',
      roles: [{ role: 'planner' }, { role: 'builder' }],
    },
    'machines:listMachines': { machines: [] },
  };
}

function renderPanelData() {
  return renderHook(() => useAgentPanelDataSubscriptions('room-1'));
}

describe('useAgentPanelDataSubscriptions status loading seam', () => {
  beforeEach(() => {
    for (const key of Object.keys(mockQueries)) delete mockQueries[key];
    Object.assign(mockQueries, settledQueries());
  });

  it('reports settled status data and lifecycle history', () => {
    const { result } = renderPanelData();

    expect(result.current.isStatusLoading).toBe(false);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.lifecycle?.hasHistory).toBe(false);
    expect(result.current.statusReadModel).toEqual([]);
  });

  it('keeps the lifecycle history unknown while agents.getViewStatus is pending', () => {
    delete mockQueries[GET_VIEW_STATUS];

    const { result } = renderPanelData();

    expect(result.current.isStatusLoading).toBe(true);
    expect(result.current.lifecycle).not.toBeNull();
    expect(result.current.lifecycle?.hasHistory).toBeUndefined();
  });

  it('reports loading while agents.listStatus is pending', () => {
    delete mockQueries[LIST_STATUS];

    const { result } = renderPanelData();

    expect(result.current.isStatusLoading).toBe(true);
    expect(result.current.isLoading).toBe(true);
    expect(result.current.statusReadModel).toBeUndefined();
  });

  it('reports loading while the team structure query is pending', () => {
    delete mockQueries[TEAM_STRUCTURE];

    const { result } = renderPanelData();

    expect(result.current.isStatusLoading).toBe(true);
    expect(result.current.lifecycle).toBeNull();
  });
});
