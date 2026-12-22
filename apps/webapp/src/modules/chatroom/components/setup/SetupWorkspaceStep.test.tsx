import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { SetupWorkspaceStep } from './SetupWorkspaceStep';
import type { UserMachine } from '../../types/machine';

const machineCapabilities = vi.hoisted(() => ({
  current: { availableHarnesses: ['cursor-sdk'] as string[] },
}));

vi.mock('@/hooks/useMachineCapabilities', () => ({
  useMachineCapabilities: () => ({
    availableHarnesses: machineCapabilities.current.availableHarnesses,
    harnessVersions: {},
  }),
}));

vi.mock('@/hooks/useRemoteFolderBrowser', () => ({
  useRemoteFolderBrowser: () => ({
    browser: null,
    open: vi.fn().mockResolvedValue(undefined),
    close: vi.fn(),
  }),
}));

const MACHINE: UserMachine = {
  machineId: 'machine-a',
  hostname: 'laptop',
  os: 'darwin',
  registeredAt: 1,
} as UserMachine;

function footerOf(element: HTMLElement): HTMLElement | null {
  return element.closest<HTMLElement>('[data-slot="setup-step-footer"]');
}

describe('SetupWorkspaceStep shared footer', () => {
  it('keeps Confirm Workspace in the footer, disabled until a folder is set', async () => {
    const user = userEvent.setup();
    render(
      <SetupWorkspaceStep
        connectedMachines={[MACHINE]}
        isLoadingMachines={false}
        onConfirm={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const confirm = screen.getByRole('button', { name: 'Confirm Workspace' });
    expect(footerOf(confirm)).not.toBeNull();
    expect(confirm).toBeDisabled();

    await user.type(screen.getByPlaceholderText(/Select a folder on/), '/tmp/workspace');
    await waitFor(() => expect(confirm).toBeEnabled());
  });

  it('confirms with the selected machine and the typed folder', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    render(
      <SetupWorkspaceStep
        connectedMachines={[MACHINE]}
        isLoadingMachines={false}
        onConfirm={onConfirm}
      />
    );

    await user.type(screen.getByPlaceholderText(/Select a folder on/), '/tmp/workspace');
    await user.click(screen.getByRole('button', { name: 'Confirm Workspace' }));

    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith('machine-a', '/tmp/workspace'));
  });

  it('shows no footer while no machine is connected', () => {
    render(
      <SetupWorkspaceStep connectedMachines={[]} isLoadingMachines={false} onConfirm={vi.fn()} />
    );

    expect(document.querySelector('[data-slot="setup-step-footer"]')).toBeNull();
  });
});

describe('SetupWorkspaceStep default machine', () => {
  it('keeps the auto-selected machine when a second machine connects', () => {
    const SECOND: UserMachine = {
      machineId: 'machine-b',
      hostname: 'desktop',
      os: 'linux',
      registeredAt: 2,
    } as UserMachine;
    const common = { isLoadingMachines: false, onConfirm: vi.fn().mockResolvedValue(undefined) };
    const { rerender } = render(<SetupWorkspaceStep {...common} connectedMachines={[]} />);

    rerender(<SetupWorkspaceStep {...common} connectedMachines={[MACHINE]} />);
    expect(screen.getByPlaceholderText('Select a folder on laptop')).toBeInTheDocument();

    rerender(<SetupWorkspaceStep {...common} connectedMachines={[MACHINE, SECOND]} />);
    expect(screen.getByPlaceholderText('Select a folder on laptop')).toBeInTheDocument();
  });
});

describe('SetupWorkspaceStep harness prerequisites', () => {
  it('keeps Harness installed not done and hides DeepSeek (SDK) when only deepseek-sdk is reported', () => {
    machineCapabilities.current = { availableHarnesses: ['deepseek-sdk'] };
    render(
      <SetupWorkspaceStep
        connectedMachines={[MACHINE]}
        isLoadingMachines={false}
        onConfirm={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(screen.getByText('Harness installed')).toBeInTheDocument();
    expect(screen.getByText(/npm install -g opencode-ai/)).toBeInTheDocument();
    expect(screen.queryByText(/DeepSeek \(SDK\)/)).toBeNull();
    machineCapabilities.current = { availableHarnesses: ['cursor-sdk'] };
  });
});
