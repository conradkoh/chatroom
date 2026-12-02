import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useMachineConfigFavorites } from './useMachineConfigFavorites';
import type { AgentHarness } from '../../../types/machine';
import { pickFavoriteModelForHarness } from '../lib/favoriteDefaults';
import { resolveTopFavoritePerRole } from '../lib/topFavoriteModels';
import type { MachineConfigEntry } from '../types/machineConfig';

const mockUseSessionQuery = vi.fn((_query: unknown, _args: unknown) => ({
  favorites: [] as MachineConfigEntry[],
}));
const mockUseSessionMutation = vi.fn(() => vi.fn());

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: (query: unknown, args: unknown) => mockUseSessionQuery(query, args),
  useSessionMutation: () => mockUseSessionMutation(),
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    machineConfigFavorites: {
      getMachineConfigFavorites: 'machineConfigFavorites:getMachineConfigFavorites',
      setMachineConfigFavorites: 'machineConfigFavorites:setMachineConfigFavorites',
    },
  },
}));

const scope = {
  machineId: 'machine-a',
  chatroomId: 'room1',
  teamId: 'duo',
  role: 'planner',
};

function entry(agentHarness: AgentHarness, model: string): MachineConfigEntry {
  return { agentHarness, model };
}

describe('useMachineConfigFavorites', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseSessionQuery.mockReturnValue({ favorites: [] });
    mockUseSessionMutation.mockReturnValue(vi.fn());
  });

  it('skips query when scope is undefined', () => {
    renderHook(() => useMachineConfigFavorites(undefined));

    expect(mockUseSessionQuery).toHaveBeenCalledWith(
      'machineConfigFavorites:getMachineConfigFavorites',
      'skip'
    );
  });

  it('skips query when teamId is empty', () => {
    renderHook(() =>
      useMachineConfigFavorites({
        machineId: 'm1',
        chatroomId: 'room1',
        teamId: '',
        role: 'planner',
      })
    );

    expect(mockUseSessionQuery).toHaveBeenCalledWith(
      'machineConfigFavorites:getMachineConfigFavorites',
      'skip'
    );
  });

  it('queries favorites when scope is complete', () => {
    renderHook(() =>
      useMachineConfigFavorites({
        machineId: 'machine-a',
        chatroomId: 'room1',
        teamId: 'duo',
        role: 'planner',
      })
    );

    expect(mockUseSessionQuery).toHaveBeenCalledWith(
      'machineConfigFavorites:getMachineConfigFavorites',
      {
        machineId: 'machine-a',
        teamRoleKey: 'team_duo#role_planner',
      }
    );
  });

  it('inserts a new favourite at index 0 so it is the top of the list', async () => {
    const existing = entry('claude-sdk', 'sonnet');
    const added = entry('claude-sdk', 'opus');
    mockUseSessionQuery.mockReturnValue({ favorites: [existing] });
    const setFavorites = vi.fn();
    mockUseSessionMutation.mockReturnValue(setFavorites);

    const { result } = renderHook(() => useMachineConfigFavorites(scope));
    await result.current.addFavorite(added);

    expect(setFavorites).toHaveBeenCalledWith({
      machineId: 'machine-a',
      teamRoleKey: 'team_duo#role_planner',
      favorites: [added, existing],
    });
  });

  it('makes the newly favourited model the top favourite for its harness and role', async () => {
    const existing = entry('claude-sdk', 'sonnet');
    const added = entry('claude-sdk', 'opus');
    mockUseSessionQuery.mockReturnValue({ favorites: [existing] });
    const setFavorites = vi.fn();
    mockUseSessionMutation.mockReturnValue(setFavorites);

    const { result } = renderHook(() => useMachineConfigFavorites(scope));
    await result.current.addFavorite(added);

    const saved = setFavorites.mock.calls[0][0].favorites as MachineConfigEntry[];

    expect(pickFavoriteModelForHarness(saved, 'claude-sdk', ['opus', 'sonnet'])).toBe('opus');
    expect(resolveTopFavoritePerRole(['planner'], new Map([['planner', saved]]))).toEqual([
      { role: 'planner', entry: added },
    ]);
  });

  it('does not save or reorder when the entry is already a favourite', async () => {
    const existing = entry('claude-sdk', 'sonnet');
    mockUseSessionQuery.mockReturnValue({ favorites: [existing] });
    const setFavorites = vi.fn();
    mockUseSessionMutation.mockReturnValue(setFavorites);

    const { result } = renderHook(() => useMachineConfigFavorites(scope));
    await result.current.addFavorite(entry('claude-sdk', 'sonnet'));

    expect(setFavorites).not.toHaveBeenCalled();
  });
});
