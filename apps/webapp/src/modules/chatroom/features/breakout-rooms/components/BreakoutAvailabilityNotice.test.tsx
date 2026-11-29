import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { BreakoutAvailabilityNotice } from './BreakoutAvailabilityNotice';
import type { BreakoutAvailability } from '../lib/breakoutCopy';

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionMutation: () => vi.fn(),
  useSessionQuery: () => undefined,
}));

function availability(overrides: Partial<BreakoutAvailability> = {}): BreakoutAvailability {
  return {
    parentChatroomId: 'parent-1' as never,
    machineId: 'machine-1',
    machineName: 'laptop-m2',
    dockerState: 'ready',
    claudeCredentialConfigured: true,
    machineOnline: true,
    runningCount: 0,
    runningCap: 3,
    runningRoomNames: [],
    activeCount: 0,
    activeCap: 20,
    canCreate: true,
    credentialCommand: 'chatroom machine breakout-credential set',
    ...overrides,
  };
}

function renderNotice(
  overrides: Partial<BreakoutAvailability>,
  extra: { onOpenWorkspaceSettings?: () => void } = {}
) {
  return render(
    <BreakoutAvailabilityNotice availability={availability(overrides)} variant="list" {...extra} />
  );
}

describe('BreakoutAvailabilityNotice', () => {
  it('renders nothing when no reason is blocking', () => {
    const { container } = renderNotice({});
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the exact copy per blocked reason', () => {
    const cases: [NonNullable<BreakoutAvailability['blockedReason']>, string][] = [
      [
        'docker_not_installed',
        'Docker is not installed on laptop-m2. Install Docker, then refresh.',
      ],
      [
        'docker_engine_down',
        'Docker is installed on laptop-m2, but its engine is not responding. Start Docker, then refresh.',
      ],
      [
        'docker_unknown',
        "Docker status on laptop-m2 is not known yet. Refresh the machine's capabilities.",
      ],
      [
        'claude_credential_missing',
        'No Claude token is stored on laptop-m2. Run this command on that machine:',
      ],
      ['machine_offline', 'laptop-m2 is offline. Rooms can be created when it reconnects.'],
      [
        'parent_no_primary_workspace',
        'This chatroom has no primary workspace. Select a workspace first.',
      ],
      [
        'parent_archived',
        'This chatroom is archived, so new breakout rooms cannot be created. Existing rooms stay readable.',
      ],
      [
        'running_cap_reached',
        'laptop-m2 already runs 3 breakout rooms: Breakout 1, Breakout 2, Breakout 3. Stop or retire one to create another.',
      ],
      [
        'active_cap_reached',
        'This chatroom already has 20 active breakout rooms. Retire one to create another.',
      ],
    ];

    for (const [blockedReason, copy] of cases) {
      const { unmount } = renderNotice({
        canCreate: false,
        blockedReason,
        runningCount: 3,
        runningRoomNames: ['Breakout 1', 'Breakout 2', 'Breakout 3'],
      });
      expect(screen.getByRole('status')).toHaveTextContent(copy);
      expect(screen.getByTestId('breakout-availability-notice')).toHaveAttribute(
        'data-blocked-reason',
        blockedReason
      );
      unmount();
    }
  });

  it('offers the capabilities refresh for each docker state', () => {
    for (const blockedReason of [
      'docker_not_installed',
      'docker_engine_down',
      'docker_unknown',
    ] as const) {
      const { unmount } = renderNotice({ canCreate: false, blockedReason });
      expect(screen.getByTestId('machine-capabilities-refresh-button')).toBeInTheDocument();
      unmount();
    }
  });

  it('shows the credential command with a copy button and never a token', () => {
    renderNotice({ canCreate: false, blockedReason: 'claude_credential_missing' });
    expect(screen.getByText('chatroom machine breakout-credential set')).toBeInTheDocument();
    expect(screen.getByTitle('Copy Command')).toBeInTheDocument();
    expect(screen.queryByTestId('machine-capabilities-refresh-button')).toBeNull();
  });

  it('opens workspace settings for the no-workspace reason', async () => {
    const user = userEvent.setup();
    const onOpenWorkspaceSettings = vi.fn();
    render(
      <BreakoutAvailabilityNotice
        availability={availability({
          canCreate: false,
          blockedReason: 'parent_no_primary_workspace',
        })}
        variant="dialog"
        onOpenWorkspaceSettings={onOpenWorkspaceSettings}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Open workspace settings' }));
    expect(onOpenWorkspaceSettings).toHaveBeenCalledTimes(1);
  });
});
