import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MachineCapabilitiesRefreshButton } from './MachineCapabilitiesRefreshButton';

const mocks = vi.hoisted(() => ({
  batch: undefined as unknown,
  requestRefresh: vi.fn(),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionMutation: () => mocks.requestRefresh,
  useSessionQuery: () => mocks.batch,
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    machines: {
      requestCapabilitiesRefresh: 'machines:requestCapabilitiesRefresh',
      getCapabilitiesRefreshBatch: 'machines:getCapabilitiesRefreshBatch',
    },
  },
}));

function completedBatch(modelCounts: Record<string, number> | undefined) {
  return {
    batch: {
      _id: 'batch-1',
      chatroomId: 'room-1',
      createdAt: 1,
      expectedMachineCount: 1,
      finishedMachineCount: 1,
      aggregateStatus: 'completed',
    },
    machines: [{ machineId: 'machine-1', status: 'completed', finishedAt: 2, modelCounts }],
  };
}

/** The control, with the live model count the picker currently shows. */
function renderButton(availableModelCount: number) {
  return (
    <MachineCapabilitiesRefreshButton
      chatroomId="room-1"
      machineId="machine-1"
      harness="codex-sdk"
      availableModelCount={availableModelCount}
      daemonConnected
      linkedToChatroom
    />
  );
}

async function pressRefresh(availableModelCount = 0) {
  const user = userEvent.setup();
  const view = render(renderButton(availableModelCount));
  await act(async () => {
    await user.click(screen.getByTestId('machine-capabilities-refresh-button'));
  });
  return view;
}

/** Delivers the terminal batch and the live count, as the two subscriptions would. */
async function settle(
  view: ReturnType<typeof render>,
  modelCounts: Record<string, number> | undefined,
  availableModelCount: number
) {
  mocks.batch = completedBatch(modelCounts);
  await act(async () => {
    view.rerender(renderButton(availableModelCount));
  });
}

beforeEach(() => {
  mocks.batch = undefined;
  mocks.requestRefresh.mockReset();
  mocks.requestRefresh.mockResolvedValue({ applied: true, batchId: 'batch-1' });
});

describe('MachineCapabilitiesRefreshButton', () => {
  it('warns inline instead of ticking when the Codex count is zero', async () => {
    const view = await pressRefresh();
    // The live count changes so the memoised component re-renders, as the
    // subscription result would; the batch count (0) still wins.
    await settle(view, { 'codex-sdk': 0 }, 1);

    expect(
      screen.getByText('No Codex (SDK) models found. Update the daemon or check its login.')
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Harness and model discovery finished')).toBeNull();
  });

  it('keeps the success tick when the Codex count is positive', async () => {
    const view = await pressRefresh();
    await settle(view, { 'codex-sdk': 84 }, 84);

    expect(screen.getByLabelText('Harness and model discovery finished')).toBeInTheDocument();
    expect(screen.queryByText(/models found/)).toBeNull();
  });

  it('warns from the live count when a daemon reports no counts and none are left', async () => {
    // Start from a non-zero live count so the memoised button re-renders when
    // the subscription delivers the terminal batch and the count drops to 0.
    const view = await pressRefresh(1);
    await settle(view, undefined, 0);

    expect(
      screen.getByText('No Codex (SDK) models found. Update the daemon or check its login.')
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Harness and model discovery finished')).toBeNull();
  });

  it('ticks from the live count when a daemon reports no counts', async () => {
    const view = await pressRefresh();
    await settle(view, undefined, 61);

    expect(screen.getByLabelText('Harness and model discovery finished')).toBeInTheDocument();
    expect(screen.queryByText(/models found/)).toBeNull();
  });
});
