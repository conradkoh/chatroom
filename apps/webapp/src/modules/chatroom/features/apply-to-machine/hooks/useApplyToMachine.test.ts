import { act, renderHook } from '@testing-library/react';
import type * as ConvexReact from 'convex/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useApplyToMachine } from './useApplyToMachine';
import type {
  ApplyToMachineCancelResult,
  ApplyToMachineDismissResult,
  ApplyToMachineRun,
  ApplyToMachineStartResult,
} from '../types/applyToMachine';

const mocks = vi.hoisted(() => ({
  currentRun: undefined as unknown,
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
      return { run: 'run' in queries ? mocks.currentRun : undefined };
    },
  };
});

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    applyToMachine: {
      getCurrentRun: 'applyToMachine:getCurrentRun',
      listTargets: 'applyToMachine:listTargets',
      start: 'applyToMachine:start',
      cancel: 'applyToMachine:cancel',
      dismiss: 'applyToMachine:dismiss',
    },
  },
}));

const TARGET = {
  chatroomId: 'room-1' as never,
  workspaceId: 'ws-1' as never,
};

const RUN: ApplyToMachineRun = {
  runId: 'run-1' as never,
  status: 'running',
  source: {
    teamStructureId: 'duo@1',
    teamName: 'Duo',
    workspaceLabel: 'host-a:/repo',
    hasSavedSettings: true,
  },
  counts: { total: 12, pending: 9, changed: 3, unchanged: 0, skipped: 0, failed: 0 },
  canCancel: true,
  createdAt: 1,
  updatedAt: 2,
};

describe('useApplyToMachine', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.currentRun = RUN;
    mocks.queries = undefined;
    mocks.sessionId = 'session-1';
    mocks.mutation.mockResolvedValue({ outcome: 'started', runId: 'run-1' });
  });

  it('reads the current run with the session and chatroom ids', () => {
    const { result } = renderHook(() => useApplyToMachine(TARGET));

    expect(mocks.queries).toEqual({
      run: {
        query: 'applyToMachine:getCurrentRun',
        args: { sessionId: 'session-1', chatroomId: 'room-1' },
      },
    });
    expect(result.current.run).toBe(RUN);
    expect(result.current.isLoading).toBe(false);
  });

  it('skips the query when the target is null', () => {
    const { result } = renderHook(() => useApplyToMachine(null));

    expect(mocks.queries).toEqual({});
    expect(result.current.run).toBeUndefined();
    expect(result.current.isLoading).toBe(false);
  });

  it('skips the query when the session id is missing', () => {
    mocks.sessionId = null;
    const { result } = renderHook(() => useApplyToMachine(TARGET));

    expect(mocks.queries).toEqual({});
    expect(result.current.run).toBeUndefined();
  });

  it('reports loading while the current-run read is unresolved', () => {
    mocks.currentRun = undefined;
    const { result } = renderHook(() => useApplyToMachine(TARGET));

    expect(result.current.run).toBeUndefined();
    expect(result.current.isLoading).toBe(true);
  });

  it('passes null through with no error', () => {
    mocks.currentRun = null;
    const { result } = renderHook(() => useApplyToMachine(TARGET));

    expect(result.current.run).toBeNull();
    expect(result.current.isLoading).toBe(false);
  });

  it('maps a query Error value to null and never throws', () => {
    mocks.currentRun = new Error('transport');
    const { result } = renderHook(() => useApplyToMachine(TARGET));

    expect(result.current.run).toBeNull();
    expect(result.current.isLoading).toBe(false);
  });

  it('starts with the chatroom and workspace ids and returns the result union', async () => {
    const started: ApplyToMachineStartResult = {
      outcome: 'started',
      runId: 'run-1' as never,
    };
    mocks.mutation.mockResolvedValue(started);
    const { result } = renderHook(() => useApplyToMachine(TARGET));

    await expect(result.current.start()).resolves.toEqual(started);
    expect(mocks.mutation).toHaveBeenCalledWith({ chatroomId: 'room-1', workspaceId: 'ws-1' });
  });

  it('throws without a workspace target', async () => {
    const { result } = renderHook(() => useApplyToMachine(null));

    await expect(result.current.start()).rejects.toThrow('No workspace to apply from.');
    expect(mocks.mutation).not.toHaveBeenCalled();
  });

  it('blocks a second start while one is in flight', async () => {
    let resolve!: (value: ApplyToMachineStartResult) => void;
    mocks.mutation.mockImplementation(
      () =>
        new Promise<ApplyToMachineStartResult>((done) => {
          resolve = done;
        })
    );
    const { result } = renderHook(() => useApplyToMachine(TARGET));

    let first!: Promise<ApplyToMachineStartResult>;
    act(() => {
      first = result.current.start();
    });

    await expect(result.current.start()).rejects.toThrow('An apply is already in progress.');
    expect(mocks.mutation).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolve({ outcome: 'in_progress' });
      await first;
    });
  });

  it('cancels the current run by id and returns the result union', async () => {
    const cancelled: ApplyToMachineCancelResult = { outcome: 'cancelled' };
    mocks.mutation.mockResolvedValue(cancelled);
    const { result } = renderHook(() => useApplyToMachine(TARGET));

    await expect(result.current.cancelRun()).resolves.toEqual(cancelled);
    expect(mocks.mutation).toHaveBeenCalledWith({ runId: 'run-1' });
  });

  it('throws when there is no run to cancel', async () => {
    mocks.currentRun = null;
    const { result } = renderHook(() => useApplyToMachine(TARGET));

    await expect(result.current.cancelRun()).rejects.toThrow('No run to cancel.');
    expect(mocks.mutation).not.toHaveBeenCalled();
  });

  it('dismisses the current run by id and returns the result union', async () => {
    const dismissed: ApplyToMachineDismissResult = { outcome: 'dismissed' };
    mocks.mutation.mockResolvedValue(dismissed);
    const { result } = renderHook(() => useApplyToMachine(TARGET));

    await expect(result.current.dismissRun()).resolves.toEqual(dismissed);
    expect(mocks.mutation).toHaveBeenCalledWith({ runId: 'run-1' });
  });

  it('throws when there is no run to dismiss', async () => {
    mocks.currentRun = null;
    const { result } = renderHook(() => useApplyToMachine(TARGET));

    await expect(result.current.dismissRun()).rejects.toThrow('No run to dismiss.');
    expect(mocks.mutation).not.toHaveBeenCalled();
  });
});
