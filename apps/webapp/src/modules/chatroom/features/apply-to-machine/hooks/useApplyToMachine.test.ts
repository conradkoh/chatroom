import { act, renderHook } from '@testing-library/react';
import type * as ConvexReact from 'convex/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useApplyToMachine } from './useApplyToMachine';
import type {
  ApplyToMachinePlan,
  ApplyToMachineResult,
  ApplyToMachineUnavailableCode,
} from '../types/applyToMachine';

const mocks = vi.hoisted(() => ({
  plan: undefined as unknown,
  queries: undefined as unknown,
  mutation: vi.fn(),
  sessionId: 'session-1' as string | null,
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionId: () => [mocks.sessionId],
  useSessionMutation: () => mocks.mutation,
}));

vi.mock('convex/react', async (importOriginal) => {
  const actual = await importOriginal<typeof ConvexReact>();
  return {
    ...actual,
    useQueries: (queries: Record<string, unknown>) => {
      mocks.queries = queries;
      return { plan: 'plan' in queries ? mocks.plan : undefined };
    },
  };
});

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    applyToMachine: {
      getApplyToMachinePlan: 'applyToMachine:getApplyToMachinePlan',
      applyToMachine: 'applyToMachine:applyToMachine',
    },
  },
}));

const TARGET = {
  chatroomId: 'room-1' as never,
  workspaceId: 'ws-1' as never,
};

const ZERO_COUNTS = {
  teamSwitched: 0,
  agentSettingsUpdated: 0,
  alreadyMatching: 0,
  skipped: 0,
  runningAgentsToStop: 0,
  runningAgentsToRestart: 0,
};

const PLAN: ApplyToMachinePlan = {
  source: {
    teamStructureId: 'duo@1',
    teamName: 'Duo',
    workspaceLabel: 'host-a:/repo',
    hasSavedSettings: true,
  },
  targets: [],
  counts: ZERO_COUNTS,
  token: 'review-token',
  unavailable: null,
};

describe('useApplyToMachine', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.plan = PLAN;
    mocks.queries = undefined;
    mocks.sessionId = 'session-1';
    mocks.mutation.mockResolvedValue({ outcome: 'stale_source' });
  });

  it('reads the plan with the session, chatroom, and workspace ids', () => {
    const { result } = renderHook(() => useApplyToMachine(TARGET));

    expect(mocks.queries).toEqual({
      plan: {
        query: 'applyToMachine:getApplyToMachinePlan',
        args: { sessionId: 'session-1', chatroomId: 'room-1', workspaceId: 'ws-1' },
      },
    });
    expect(result.current.plan).toBe(PLAN);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.unavailableReason).toBeNull();
    expect(result.current.isApplying).toBe(false);
  });

  it('reports loading while the plan read is unresolved', () => {
    mocks.plan = undefined;
    const { result } = renderHook(() => useApplyToMachine(TARGET));

    expect(result.current.plan).toBeUndefined();
    expect(result.current.isLoading).toBe(true);
    expect(result.current.unavailableReason).toBeNull();
  });

  it('skips the query and reports no workspace when the target is null', () => {
    const { result } = renderHook(() => useApplyToMachine(null));

    expect(mocks.queries).toEqual({});
    expect(result.current.isLoading).toBe(false);
    expect(result.current.unavailableReason).toBe(
      'This chatroom has no active workspace. Open a workspace on the machine first.'
    );
  });

  it.each<[ApplyToMachineUnavailableCode, string]>([
    ['no_team', 'Select a team in this chatroom first.'],
    [
      'no_workspace',
      'This chatroom has no active workspace. Open a workspace on the machine first.',
    ],
    ['machine_not_owned', "This workspace's machine is not registered to you."],
  ])('maps the %s unavailable plan to the fixed copy', (code, expected) => {
    mocks.plan = {
      ...PLAN,
      unavailable: { code, message: 'backend text' },
    };
    const { result } = renderHook(() => useApplyToMachine(TARGET));

    expect(result.current.unavailableReason).toBe(expected);
  });

  it('maps a query Error value through describeError with the plan fallback', () => {
    mocks.plan = new Error('transport');
    const { result } = renderHook(() => useApplyToMachine(TARGET));

    expect(result.current.plan).toBeUndefined();
    expect(result.current.isLoading).toBe(false);
    expect(result.current.unavailableReason).toBe(
      'Could not check the other chatrooms. Try again.'
    );
  });

  it('sends the plan token in the one apply and returns the result unchanged', async () => {
    mocks.mutation.mockResolvedValue({ outcome: 'stale_source' });
    const { result } = renderHook(() => useApplyToMachine(TARGET));

    await expect(result.current.apply()).resolves.toEqual({ outcome: 'stale_source' });
    expect(mocks.mutation).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      workspaceId: 'ws-1',
      token: 'review-token',
    });
  });

  it('returns a complete result unchanged', async () => {
    const complete: ApplyToMachineResult = {
      outcome: 'complete',
      targets: [{ chatroomId: 'room-a' as never, displayName: 'Alpha', outcome: 'updated' }],
    };
    mocks.mutation.mockResolvedValue(complete);
    const { result } = renderHook(() => useApplyToMachine(TARGET));

    await expect(result.current.apply()).resolves.toEqual(complete);
  });

  it('blocks a second apply while one is in flight', async () => {
    let resolve!: (value: ApplyToMachineResult) => void;
    mocks.mutation.mockImplementation(
      () =>
        new Promise<ApplyToMachineResult>((done) => {
          resolve = done;
        })
    );
    const { result } = renderHook(() => useApplyToMachine(TARGET));

    let first!: Promise<ApplyToMachineResult>;
    act(() => {
      first = result.current.apply();
    });

    expect(result.current.isApplying).toBe(true);
    await expect(result.current.apply()).rejects.toThrow('An apply is already in progress.');
    expect(mocks.mutation).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolve({ outcome: 'stale_source' });
      await first;
    });
    expect(result.current.isApplying).toBe(false);
  });

  it('throws without a plan and propagates a mutation failure', async () => {
    mocks.plan = undefined;
    const withoutPlan = renderHook(() => useApplyToMachine(TARGET));
    await expect(withoutPlan.result.current.apply()).rejects.toThrow('No plan to apply.');
    withoutPlan.unmount();

    mocks.plan = PLAN;
    mocks.mutation.mockRejectedValue(new Error('transport'));
    const { result } = renderHook(() => useApplyToMachine(TARGET));
    await expect(result.current.apply()).rejects.toThrow('transport');
    expect(result.current.isApplying).toBe(false);
  });

  it('returns reviewAgain as the idle no-op for the re-read plan', () => {
    const { result } = renderHook(() => useApplyToMachine(TARGET));

    expect(result.current.reviewAgain()).toBeUndefined();
  });
});
