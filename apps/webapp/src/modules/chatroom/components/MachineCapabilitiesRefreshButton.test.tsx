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

async function pressRefresh() {
  const user = userEvent.setup();
  const view = render(
    <MachineCapabilitiesRefreshButton
      chatroomId="room-1"
      machineId="machine-1"
      harness="codex-sdk"
      availableModelCount={0}
      daemonConnected
      linkedToChatroom
    />
  );
  await act(async () => {
    await user.click(screen.getByTestId('machine-capabilities-refresh-button'));
  });
  return view;
}

beforeEach(() => {
  mocks.batch = undefined;
  mocks.requestRefresh.mockReset();
  mocks.requestRefresh.mockResolvedValue({ applied: true, batchId: 'batch-1' });
});

describe('MachineCapabilitiesRefreshButton', () => {
  it('warns inline instead of ticking when the Codex count is zero', async () => {
    const view = await pressRefresh();

    mocks.batch = completedBatch({ 'codex-sdk': 0 });
    await act(async () => {
      // The live count changes so the memoised component re-renders, as the
      // subscription result would; the batch count (0) still wins.
      view.rerender(
        <MachineCapabilitiesRefreshButton
          chatroomId="room-1"
          machineId="machine-1"
          harness="codex-sdk"
          availableModelCount={1}
          daemonConnected
          linkedToChatroom
        />
      );
    });

    expect(
      screen.getByText('No Codex (SDK) models found. Update the daemon or check its login.')
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Harness and model discovery finished')).toBeNull();
  });

  it('keeps the success tick when the Codex count is positive', async () => {
    const view = await pressRefresh();

    mocks.batch = completedBatch({ 'codex-sdk': 84 });
    await act(async () => {
      view.rerender(
        <MachineCapabilitiesRefreshButton
          chatroomId="room-1"
          machineId="machine-1"
          harness="codex-sdk"
          availableModelCount={84}
          daemonConnected
          linkedToChatroom
        />
      );
    });

    expect(screen.getByLabelText('Harness and model discovery finished')).toBeInTheDocument();
    expect(screen.queryByText(/models found/)).toBeNull();
  });
});
