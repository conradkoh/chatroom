import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useChatroomTeamSwitch } from './useChatroomTeamSwitch';

const mocks = vi.hoisted(() => ({
  updateTeam: vi.fn(),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionMutation: () => mocks.updateTeam,
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    chatrooms: { updateTeam: 'chatrooms:updateTeam' },
    agents: { getAgentFavoritePlan: 'agents:getAgentFavoritePlan' },
  },
}));

const TARGET = { teamStructureId: 'solo', teamName: 'Solo' };
const ACTIVE = { teamStructureId: 'trio', updatedAt: 7 };

function switched(unavailableMachineCount = 0, acceptedStopCount = 1) {
  return {
    outcome: 'switched' as const,
    activeTeam: { teamStructureId: 'solo', updatedAt: 8 },
    commandIds: Array.from({ length: acceptedStopCount }, (_, index) => `stop-${index}`),
    unavailableMachineCount,
    reassignedTaskCount: 0,
    hadRunningOrStarting: true,
    activeAgentCount: 3,
  };
}

function confirmationRequired(count = 3) {
  return {
    outcome: 'confirmation_required' as const,
    activeTeam: ACTIVE,
    hadRunningOrStarting: true,
    activeAgentCount: count,
  };
}

function renderSwitch() {
  return renderHook(() => useChatroomTeamSwitch({ chatroomId: 'room-1' }));
}

describe('useChatroomTeamSwitch', () => {
  beforeEach(() => {
    mocks.updateTeam.mockReset();
  });

  it('switches an idle room with one guarded write and no dialog', async () => {
    mocks.updateTeam.mockResolvedValue(switched());

    const { result } = renderSwitch();
    act(() => result.current.requestSwitch(TARGET));

    await waitFor(() => expect(result.current.phase).toBe('idle'));
    expect(mocks.updateTeam).toHaveBeenCalledTimes(1);
    expect(mocks.updateTeam).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      teamStructureId: 'solo',
      confirmation: 'if-idle',
    });
    expect(result.current.dialogProps.open).toBe(false);
    expect(result.current.feedback).toBeNull();
  });

  it('stores the backend count and token, then confirms with that token', async () => {
    mocks.updateTeam.mockResolvedValueOnce(confirmationRequired(3));
    mocks.updateTeam.mockResolvedValueOnce(switched());

    const { result } = renderSwitch();
    await act(async () => result.current.requestSwitch(TARGET));

    expect(result.current.phase).toBe('confirming');
    expect(result.current.dialogProps.open).toBe(true);
    expect(result.current.dialogProps.teamName).toBe('Solo');
    expect(result.current.dialogProps.agentCount).toBe(3);
    expect(result.current.isBusy).toBe(false);

    await act(async () => result.current.dialogProps.onConfirm());

    expect(mocks.updateTeam).toHaveBeenLastCalledWith({
      chatroomId: 'room-1',
      teamStructureId: 'solo',
      confirmation: 'confirmed',
      expectedTeam: ACTIVE,
    });
    await waitFor(() => expect(result.current.phase).toBe('idle'));
    expect(result.current.dialogProps.open).toBe(false);
    expect(result.current.feedback).toBeNull();
  });

  it('cancel performs zero further writes', async () => {
    mocks.updateTeam.mockResolvedValue(confirmationRequired());

    const { result } = renderSwitch();
    await act(async () => result.current.requestSwitch(TARGET));
    act(() => result.current.dialogProps.onCancel());

    expect(result.current.phase).toBe('idle');
    expect(result.current.dialogProps.open).toBe(false);
    expect(mocks.updateTeam).toHaveBeenCalledTimes(1);
  });

  it('conflict offers Try again, which reissues the guarded if-idle call', async () => {
    mocks.updateTeam.mockResolvedValueOnce(confirmationRequired(2));
    mocks.updateTeam.mockResolvedValueOnce({
      outcome: 'conflict' as const,
      activeTeam: { teamStructureId: 'duo', updatedAt: 9 },
      hadRunningOrStarting: true,
      activeAgentCount: 2,
    });
    mocks.updateTeam.mockResolvedValueOnce(switched());

    const { result } = renderSwitch();
    await act(async () => result.current.requestSwitch(TARGET));
    await act(async () => result.current.dialogProps.onConfirm());

    expect(result.current.phase).toBe('conflict');
    expect(result.current.dialogProps.open).toBe(true);

    await act(async () => result.current.dialogProps.onTryAgain());

    await waitFor(() => expect(result.current.phase).toBe('idle'));
    expect(mocks.updateTeam).toHaveBeenLastCalledWith({
      chatroomId: 'room-1',
      teamStructureId: 'solo',
      confirmation: 'if-idle',
    });
    expect(mocks.updateTeam).toHaveBeenCalledTimes(3);
  });

  it('error offers Retry, which re-sends the confirmed call with the same token', async () => {
    mocks.updateTeam.mockResolvedValueOnce(confirmationRequired(2));
    mocks.updateTeam.mockRejectedValueOnce(new Error('network down'));
    mocks.updateTeam.mockResolvedValueOnce(switched());

    const { result } = renderSwitch();
    await act(async () => result.current.requestSwitch(TARGET));
    await act(async () => result.current.dialogProps.onConfirm());

    expect(result.current.phase).toBe('error');

    await act(async () => result.current.dialogProps.onRetry());

    await waitFor(() => expect(result.current.phase).toBe('idle'));
    expect(mocks.updateTeam).toHaveBeenLastCalledWith({
      chatroomId: 'room-1',
      teamStructureId: 'solo',
      confirmation: 'confirmed',
      expectedTeam: ACTIVE,
    });
  });

  it('carries the describeError copy into the confirmation error phase', async () => {
    mocks.updateTeam.mockResolvedValueOnce(confirmationRequired(2));
    mocks.updateTeam.mockRejectedValueOnce({
      data: { code: 'AGENT_OPERATION_LIMIT', message: 'Too many favourite rows to copy.' },
    });

    const { result } = renderSwitch();
    await act(async () => result.current.requestSwitch(TARGET));
    await act(async () => result.current.dialogProps.onConfirm());

    expect(result.current.phase).toBe('error');
    expect(result.current.dialogProps.errorMessage).toBe('Too many favourite rows to copy.');
  });

  it('falls back to the generic confirmation error copy for an unknown error', async () => {
    mocks.updateTeam.mockResolvedValueOnce(confirmationRequired(2));
    mocks.updateTeam.mockRejectedValueOnce(new Error('network down'));

    const { result } = renderSwitch();
    await act(async () => result.current.requestSwitch(TARGET));
    await act(async () => result.current.dialogProps.onConfirm());

    expect(result.current.phase).toBe('error');
    expect(result.current.dialogProps.errorMessage).toBe("Couldn't switch teams.");
  });

  it('ignores a second request while the first is checking', async () => {
    let resolve!: (value: unknown) => void;
    mocks.updateTeam.mockReturnValue(new Promise((done) => (resolve = done)));

    const { result } = renderSwitch();
    act(() => {
      result.current.requestSwitch(TARGET);
      result.current.requestSwitch(TARGET);
    });

    expect(mocks.updateTeam).toHaveBeenCalledTimes(1);

    await act(async () => resolve(switched()));
    await waitFor(() => expect(result.current.phase).toBe('idle'));
  });

  it('ignores confirmation clicks once already switching', async () => {
    mocks.updateTeam.mockResolvedValueOnce(confirmationRequired());
    let resolve!: (value: unknown) => void;

    const { result } = renderSwitch();
    await act(async () => result.current.requestSwitch(TARGET));
    mocks.updateTeam.mockReturnValue(new Promise((done) => (resolve = done)));

    act(() => {
      result.current.dialogProps.onConfirm();
      result.current.dialogProps.onConfirm();
    });

    expect(mocks.updateTeam).toHaveBeenCalledTimes(2);
    await act(async () => resolve(switched()));
  });

  it.each([0, 1])(
    'returns no feedback when all machines accepted and %i stops were queued',
    async (stops) => {
      mocks.updateTeam.mockResolvedValue(switched(0, stops));

      const { result } = renderSwitch();
      await act(async () => result.current.requestSwitch(TARGET));

      expect(result.current.phase).toBe('idle');
      expect(result.current.feedback).toBeNull();
    }
  );

  it.each([
    [
      1,
      1,
      'Team switched to Solo. Agents are stopping; 1 machine is unavailable, so no stop was queued for its agents and its status was cleared.',
    ],
    [
      3,
      1,
      'Team switched to Solo. Agents are stopping; 3 machines are unavailable, so no stop was queued for their agents and their statuses were cleared.',
    ],
    [
      1,
      0,
      'Team switched to Solo. 1 machine is unavailable, so no stop was queued for its agents and its status was cleared.',
    ],
  ])(
    'writes the warning when %i machine(s) are unavailable and %i stop(s) were accepted',
    async (count, stops, expected) => {
      mocks.updateTeam.mockResolvedValue(switched(count, stops));

      const { result } = renderSwitch();
      await act(async () => result.current.requestSwitch(TARGET));

      expect(result.current.feedback).toEqual({ tone: 'info', message: expected });
    }
  );

  it('reports a thrown first call as error feedback and returns idle', async () => {
    mocks.updateTeam.mockRejectedValue(new Error('No access'));

    const { result } = renderSwitch();
    await act(async () => result.current.requestSwitch(TARGET));

    expect(result.current.phase).toBe('idle');
    expect(result.current.feedback).toEqual({ tone: 'error', message: "Couldn't switch teams." });
  });

  it('copies the backend payload message for a coded rejection on the idle path', async () => {
    mocks.updateTeam.mockRejectedValue({
      data: { code: 'AGENT_OPERATION_LIMIT', message: 'Too many favourite rows to copy.' },
    });

    const { result } = renderSwitch();
    await act(async () => result.current.requestSwitch(TARGET));

    expect(result.current.phase).toBe('idle');
    expect(result.current.feedback).toEqual({
      tone: 'error',
      message: 'Too many favourite rows to copy.',
    });
  });

  it('falls back to the generic message when the error has no message', async () => {
    mocks.updateTeam.mockRejectedValue({});

    const { result } = renderSwitch();
    await act(async () => result.current.requestSwitch(TARGET));

    expect(result.current.feedback?.message).toBe("Couldn't switch teams.");
  });

  it('clears feedback on dismiss and on a later quiet switch', async () => {
    mocks.updateTeam.mockResolvedValueOnce(switched(1));
    mocks.updateTeam.mockResolvedValueOnce(switched(1));
    mocks.updateTeam.mockResolvedValueOnce(switched(0, 0));

    const { result } = renderSwitch();
    await act(async () => result.current.requestSwitch(TARGET));
    expect(result.current.feedback).not.toBeNull();

    act(() => result.current.dismissFeedback());
    expect(result.current.feedback).toBeNull();

    await act(async () => result.current.requestSwitch(TARGET));
    expect(result.current.feedback).not.toBeNull();

    await act(async () => result.current.requestSwitch(TARGET));
    expect(result.current.feedback).toBeNull();
  });

  it('ignores a late result after the chatroom changes', async () => {
    let resolve!: (value: unknown) => void;
    mocks.updateTeam.mockReturnValue(new Promise((done) => (resolve = done)));

    const { result, rerender } = renderHook(
      ({ chatroomId }: { chatroomId: string }) => useChatroomTeamSwitch({ chatroomId }),
      { initialProps: { chatroomId: 'room-1' } }
    );
    act(() => result.current.requestSwitch(TARGET));
    rerender({ chatroomId: 'room-2' });

    await act(async () => resolve(switched(1)));

    expect(result.current.phase).toBe('idle');
    expect(result.current.feedback).toBeNull();
  });
});
