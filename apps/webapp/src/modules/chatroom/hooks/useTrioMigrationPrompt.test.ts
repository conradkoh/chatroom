import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useTrioMigrationPrompt } from './useTrioMigrationPrompt';

type Offer = { eligible: boolean } | undefined;

const mocks = vi.hoisted(() => ({
  offer: undefined as Offer,
  updateTeam: vi.fn(),
  dismiss: vi.fn(),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: () => mocks.offer,
  useSessionMutation: (ref: unknown) =>
    String(ref).includes('updateTeam') ? mocks.updateTeam : mocks.dismiss,
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    chatrooms: {
      getTrioMigrationOffer: 'chatrooms:getTrioMigrationOffer',
      dismissTrioMigrationPrompt: 'chatrooms:dismissTrioMigrationPrompt',
      updateTeam: 'chatrooms:updateTeam',
    },
    agents: { getAgentFavoritePlan: 'agents:getAgentFavoritePlan' },
  },
}));

const ACTIVE_TEAM = { teamStructureId: 'trio', updatedAt: 7 };

function switched(unavailableMachineCount = 0) {
  return {
    outcome: 'switched' as const,
    activeTeam: { teamStructureId: 'trio-v2', updatedAt: 8 },
    commandIds: unavailableMachineCount === 0 ? ['stop-0'] : [],
    unavailableMachineCount,
    reassignedTaskCount: 0,
    hadRunningOrStarting: true,
    activeAgentCount: 2,
  };
}

function confirmationRequired(activeAgentCount = 2) {
  return {
    outcome: 'confirmation_required' as const,
    activeTeam: ACTIVE_TEAM,
    hadRunningOrStarting: true,
    activeAgentCount,
  };
}

function renderPrompt(offer: Offer) {
  mocks.offer = offer;
  const view = renderHook(() => useTrioMigrationPrompt({ chatroomId: 'room-1' }));
  return {
    ...view,
    setOffer(next: Offer) {
      mocks.offer = next;
      view.rerender();
    },
  };
}

describe('useTrioMigrationPrompt', () => {
  beforeEach(() => {
    mocks.updateTeam.mockReset();
    mocks.dismiss.mockReset();
    mocks.dismiss.mockResolvedValue({ answered: true });
  });

  it('stays pending and closed while the offer query has not settled', () => {
    const { result } = renderPrompt(undefined);

    expect(result.current.offerStatus).toBe('pending');
    expect(result.current.promptProps.open).toBe(false);
    expect(result.current.moveNotice).toBeNull();
  });

  it('opens for an eligible room and closes for this page load without a write', () => {
    const { result, setOffer } = renderPrompt({ eligible: true });
    expect(result.current.offerStatus).toBe('eligible');
    expect(result.current.promptProps.open).toBe(true);

    act(() => result.current.promptProps.onClose());

    expect(result.current.promptProps.open).toBe(false);
    expect(mocks.dismiss).not.toHaveBeenCalled();
    expect(mocks.updateTeam).not.toHaveBeenCalled();

    setOffer({ eligible: true });
    expect(result.current.promptProps.open).toBe(false);
  });

  it('dismisses once, shows Saving…, and closes when the offer settles ineligible', async () => {
    let resolveDismiss!: (value: unknown) => void;
    mocks.dismiss.mockReturnValue(new Promise((done) => (resolveDismiss = done)));

    const { result, setOffer } = renderPrompt({ eligible: true });

    act(() => result.current.promptProps.onDismiss());

    expect(mocks.dismiss).toHaveBeenCalledTimes(1);
    expect(mocks.dismiss).toHaveBeenCalledWith({ chatroomId: 'room-1' });
    expect(result.current.promptProps.busyAction).toBe('dismiss');
    expect(result.current.promptProps.locked).toBe(true);

    // Two clicks in one tick still do one write.
    act(() => result.current.promptProps.onDismiss());
    expect(mocks.dismiss).toHaveBeenCalledTimes(1);

    await act(async () => resolveDismiss({ answered: true }));
    setOffer({ eligible: false });

    expect(result.current.offerStatus).toBe('ineligible');
    expect(result.current.promptProps.open).toBe(false);
    expect(result.current.moveNotice).toBeNull();
  });

  it('keeps the prompt open and shows the fallback copy when dismissal throws', async () => {
    mocks.dismiss.mockRejectedValue(new Error('No access'));

    const { result } = renderPrompt({ eligible: true });
    await act(async () => result.current.promptProps.onDismiss());

    expect(result.current.promptProps.open).toBe(true);
    expect(result.current.promptProps.errorMessage).toBe("Couldn't save your answer.");
    expect(result.current.promptProps.busyAction).toBeNull();
    expect(result.current.promptProps.locked).toBe(false);
  });

  it('moves an idle room with one if-idle call and records the post-move notice', async () => {
    mocks.updateTeam.mockResolvedValueOnce(switched());

    const { result, setOffer } = renderPrompt({ eligible: true });

    act(() => result.current.promptProps.onMove());

    expect(mocks.updateTeam).toHaveBeenCalledTimes(1);
    expect(mocks.updateTeam).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      teamStructureId: 'trio-v2@1',
      confirmation: 'if-idle',
    });
    expect(result.current.promptProps.busyAction).toBe('move');
    expect(result.current.promptProps.locked).toBe(true);
    expect(result.current.promptProps.confirmDialogProps.open).toBe(false);

    await waitFor(() => expect(result.current.promptProps.locked).toBe(false));
    setOffer({ eligible: false });

    expect(result.current.promptProps.open).toBe(false);
    expect(result.current.moveNotice).toEqual({
      tone: 'success',
      message:
        'Moved to Trio v2. Your favourite models are ready — start the team when you are ready.',
    });
  });

  it('prepends the unavailable-machine warning to the post-move notice', async () => {
    mocks.updateTeam.mockResolvedValueOnce(switched(1));

    const { result, setOffer } = renderPrompt({ eligible: true });
    await act(async () => result.current.promptProps.onMove());
    await waitFor(() => expect(result.current.promptProps.locked).toBe(false));
    setOffer({ eligible: false });
    await waitFor(() => expect(result.current.moveNotice).not.toBeNull());

    expect(result.current.moveNotice?.message).toBe(
      'Team switched to Trio v2. 1 machine is unavailable, so no stop was queued for its agents and its status was cleared. Your favourite models are ready — start the team when you are ready.'
    );
  });

  it('asks for confirmation on a busy room and cancels without a second write', async () => {
    mocks.updateTeam.mockResolvedValueOnce(confirmationRequired(2));

    const { result, setOffer } = renderPrompt({ eligible: true });
    await act(async () => result.current.promptProps.onMove());

    expect(result.current.promptProps.confirmDialogProps.open).toBe(true);
    expect(result.current.promptProps.confirmDialogProps.phase).toBe('confirming');
    expect(result.current.promptProps.confirmDialogProps.agentCount).toBe(2);
    expect(result.current.promptProps.confirmDialogProps.teamName).toBe('Trio v2');
    expect(result.current.promptProps.locked).toBe(true);

    act(() => result.current.promptProps.confirmDialogProps.onCancel());

    expect(mocks.updateTeam).toHaveBeenCalledTimes(1);
    expect(result.current.promptProps.open).toBe(true);
    expect(result.current.promptProps.confirmDialogProps.open).toBe(false);

    setOffer({ eligible: false });
    expect(result.current.moveNotice).toBeNull();
  });

  it('confirms a busy move with the backend token and records the post-move notice', async () => {
    mocks.updateTeam.mockResolvedValueOnce(confirmationRequired(2));
    mocks.updateTeam.mockResolvedValueOnce(switched());

    const { result, setOffer } = renderPrompt({ eligible: true });
    await act(async () => result.current.promptProps.onMove());
    await act(async () => result.current.promptProps.confirmDialogProps.onConfirm());

    expect(mocks.updateTeam).toHaveBeenLastCalledWith({
      chatroomId: 'room-1',
      teamStructureId: 'trio-v2@1',
      confirmation: 'confirmed',
      expectedTeam: ACTIVE_TEAM,
    });

    await waitFor(() => expect(result.current.promptProps.confirmDialogProps.open).toBe(false));
    setOffer({ eligible: false });

    expect(result.current.promptProps.open).toBe(false);
    expect(result.current.moveNotice?.message).toBe(
      'Moved to Trio v2. Your favourite models are ready — start the team when you are ready.'
    );
  });

  it('shows the inline error on an idle-path failure and lets the move be retried', async () => {
    mocks.updateTeam.mockRejectedValueOnce(new Error('network down'));
    mocks.updateTeam.mockResolvedValueOnce(switched());

    const { result, setOffer } = renderPrompt({ eligible: true });
    await act(async () => result.current.promptProps.onMove());

    expect(result.current.promptProps.open).toBe(true);
    expect(result.current.promptProps.errorMessage).toBe("Couldn't switch teams.");
    expect(result.current.promptProps.locked).toBe(false);

    await act(async () => result.current.promptProps.onMove());

    expect(mocks.updateTeam).toHaveBeenCalledTimes(2);
    expect(mocks.updateTeam).toHaveBeenLastCalledWith({
      chatroomId: 'room-1',
      teamStructureId: 'trio-v2@1',
      confirmation: 'if-idle',
    });

    setOffer({ eligible: false });
    await waitFor(() => expect(result.current.moveNotice).not.toBeNull());
    expect(result.current.moveNotice?.tone).toBe('success');
  });

  it('carries the coded payload copy into the confirmation error phase', async () => {
    mocks.updateTeam.mockResolvedValueOnce(confirmationRequired(1));
    mocks.updateTeam.mockRejectedValueOnce({
      data: { code: 'AGENT_OPERATION_LIMIT', message: 'Too many favourite rows to copy.' },
    });

    const { result } = renderPrompt({ eligible: true });
    await act(async () => result.current.promptProps.onMove());
    await act(async () => result.current.promptProps.confirmDialogProps.onConfirm());

    expect(result.current.promptProps.confirmDialogProps.phase).toBe('error');
    expect(result.current.promptProps.confirmDialogProps.errorMessage).toBe(
      'Too many favourite rows to copy.'
    );
    expect(result.current.promptProps.errorMessage).toBeNull();
  });

  it('shows the conflict phase and reissues if-idle on Try again', async () => {
    mocks.updateTeam.mockResolvedValueOnce(confirmationRequired(2));
    mocks.updateTeam.mockResolvedValueOnce({
      outcome: 'conflict' as const,
      activeTeam: { teamStructureId: 'duo', updatedAt: 9 },
      hadRunningOrStarting: true,
      activeAgentCount: 2,
    });
    mocks.updateTeam.mockResolvedValueOnce(switched());

    const { result, setOffer } = renderPrompt({ eligible: true });
    await act(async () => result.current.promptProps.onMove());
    await act(async () => result.current.promptProps.confirmDialogProps.onConfirm());
    expect(result.current.promptProps.confirmDialogProps.phase).toBe('conflict');

    await act(async () => result.current.promptProps.confirmDialogProps.onTryAgain());

    expect(mocks.updateTeam).toHaveBeenCalledTimes(3);
    expect(mocks.updateTeam).toHaveBeenLastCalledWith({
      chatroomId: 'room-1',
      teamStructureId: 'trio-v2@1',
      confirmation: 'if-idle',
    });

    await waitFor(() => expect(result.current.promptProps.locked).toBe(false));
    setOffer({ eligible: false });
    await waitFor(() => expect(result.current.moveNotice).not.toBeNull());
  });

  it('clears the move notice', async () => {
    mocks.updateTeam.mockResolvedValueOnce(switched());

    const { result, setOffer } = renderPrompt({ eligible: true });
    await act(async () => result.current.promptProps.onMove());
    await waitFor(() => expect(result.current.promptProps.locked).toBe(false));
    setOffer({ eligible: false });
    await waitFor(() => expect(result.current.moveNotice).not.toBeNull());

    act(() => result.current.clearMoveNotice());
    expect(result.current.moveNotice).toBeNull();
  });

  it('resets every local outcome when the chatroom changes', () => {
    mocks.offer = { eligible: true };
    const { result, rerender } = renderHook(
      ({ chatroomId }: { chatroomId: string }) => useTrioMigrationPrompt({ chatroomId }),
      { initialProps: { chatroomId: 'room-1' } }
    );
    act(() => result.current.promptProps.onClose());
    expect(result.current.promptProps.open).toBe(false);

    mocks.offer = { eligible: true };
    rerender({ chatroomId: 'room-2' });

    expect(result.current.offerStatus).toBe('eligible');
    expect(result.current.promptProps.open).toBe(true);
  });

  it('ignores Dismiss while the confirmation dialog holds the switch', async () => {
    mocks.updateTeam.mockResolvedValueOnce(confirmationRequired(2));

    const { result, setOffer } = renderPrompt({ eligible: true });
    await act(async () => result.current.promptProps.onMove());
    expect(result.current.promptProps.confirmDialogProps.open).toBe(true);

    act(() => result.current.promptProps.onDismiss());
    setOffer({ eligible: false });

    expect(mocks.dismiss).not.toHaveBeenCalled();
    expect(result.current.moveNotice).toBeNull();
  });

  it('ignores Move while a dismissal is saving', () => {
    mocks.dismiss.mockReturnValue(new Promise(() => {}));

    const { result } = renderPrompt({ eligible: true });
    act(() => result.current.promptProps.onDismiss());
    act(() => result.current.promptProps.onMove());

    expect(mocks.updateTeam).not.toHaveBeenCalled();
  });

  it('issues one if-idle write when two Move clicks land in the same tick', async () => {
    mocks.updateTeam.mockResolvedValueOnce(switched());

    const { result } = renderPrompt({ eligible: true });
    act(() => {
      result.current.promptProps.onMove();
      result.current.promptProps.onMove();
    });

    expect(mocks.updateTeam).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(result.current.promptProps.locked).toBe(false));
  });

  it('does not report a move notice after a cancelled confirmation and a later dismissal', async () => {
    mocks.updateTeam.mockResolvedValueOnce(confirmationRequired(2));

    const { result, setOffer } = renderPrompt({ eligible: true });
    await act(async () => result.current.promptProps.onMove());
    act(() => result.current.promptProps.confirmDialogProps.onCancel());

    await act(async () => result.current.promptProps.onDismiss());
    setOffer({ eligible: false });

    expect(result.current.promptProps.open).toBe(false);
    expect(result.current.moveNotice).toBeNull();
  });
});
