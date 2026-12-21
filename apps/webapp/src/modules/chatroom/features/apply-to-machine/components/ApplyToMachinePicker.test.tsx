import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApplyToMachinePicker, type ApplyToMachinePickerProps } from './ApplyToMachinePicker';
import type {
  ApplyToMachinePlan,
  ApplyToMachinePlanCounts,
  ApplyToMachinePlanTarget,
} from '../types/applyToMachine';

const mockIsDesktop = vi.fn(() => true);

vi.mock('@/hooks/useIsDesktop', () => ({
  useIsDesktop: () => mockIsDesktop(),
}));

vi.mock('@/hooks/useMobileKeyboard', () => ({
  useVisualViewportKeyboardInset: () => 0,
  useVisualViewportOffsetTop: () => 0,
}));

// jsdom has no matchMedia. The shell reads it for the desktop split.
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: true,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

const ZERO_COUNTS: ApplyToMachinePlanCounts = {
  teamSwitched: 0,
  agentSettingsUpdated: 0,
  alreadyMatching: 0,
  skipped: 0,
  runningAgentsToStop: 0,
  runningAgentsToRestart: 0,
};

const TARGETS: ApplyToMachinePlanTarget[] = [
  { chatroomId: 'room-alpha' as never, displayName: 'Alpha', kind: 'team_switch' },
];

const HEALTHY_PLAN: ApplyToMachinePlan = {
  source: {
    teamStructureId: 'duo@1',
    teamName: 'Duo',
    workspaceLabel: 'host-a:/repo',
    hasSavedSettings: true,
  },
  targets: TARGETS,
  counts: { ...ZERO_COUNTS, teamSwitched: 1 },
  token: 'review-token',
  unavailable: null,
};

function makeProps(overrides: Partial<ApplyToMachinePickerProps> = {}): ApplyToMachinePickerProps {
  return {
    plan: HEALTHY_PLAN,
    isLoading: false,
    unavailableReason: null,
    disabled: false,
    triggerRef: { current: null },
    onOpenDialog: vi.fn(),
    ...overrides,
  };
}

function renderPicker(overrides: Partial<ApplyToMachinePickerProps> = {}) {
  const props = makeProps(overrides);
  const view = render(<ApplyToMachinePicker {...props} />);
  return { ...view, props };
}

const trigger = () => screen.getByTestId('apply-to-machine-trigger');

async function openPopover() {
  await userEvent.click(trigger());
  await screen.findByRole('option');
}

describe('ApplyToMachinePicker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsDesktop.mockReturnValue(true);
  });

  describe('trigger', () => {
    it('names the trigger, sets its tooltip, and renders the 12px MonitorUp icon', () => {
      renderPicker();

      expect(trigger().tagName).toBe('BUTTON');
      expect(trigger()).toHaveAttribute('aria-label', 'Apply to machine');
      expect(trigger()).toHaveAttribute('title', 'Apply to machine');
      expect(trigger()).toHaveClass('h-[29px]', 'w-[29px]', 'shrink-0');
      const icon = trigger().querySelector('svg');
      expect(icon).not.toBeNull();
      expect(icon).toHaveAttribute('aria-hidden', 'true');
      expect(icon).toHaveAttribute('width', '12');
      expect(icon).not.toHaveClass('animate-spin');
    });

    it('is reachable by Tab', async () => {
      renderPicker();

      await userEvent.tab();

      expect(trigger()).toHaveFocus();
    });

    it('is disabled while the team switch is busy and cannot open the picker', async () => {
      renderPicker({ disabled: true });

      expect(trigger()).toBeDisabled();
      await userEvent.click(trigger());
      expect(screen.queryByRole('option')).toBeNull();
    });

    it('is disabled, busy, and shows a spinner while the plan loads', () => {
      renderPicker({ isLoading: true, plan: undefined });

      expect(trigger()).toBeDisabled();
      expect(trigger()).toHaveAttribute('aria-busy', 'true');
      expect(trigger().querySelector('svg')).toHaveClass('animate-spin');
    });

    it('is disabled and cannot open while the plan is unavailable', async () => {
      renderPicker({
        plan: {
          ...HEALTHY_PLAN,
          targets: [],
          counts: ZERO_COUNTS,
          token: '',
          unavailable: { code: 'no_team', message: 'Select a team in this chatroom first.' },
        },
        unavailableReason: 'Select a team in this chatroom first.',
      });

      expect(trigger()).toBeDisabled();
      await userEvent.click(trigger());
      expect(screen.queryByRole('option')).toBeNull();
    });

    it('is not busy and shows no aria-busy attribute once loaded', () => {
      renderPicker();

      expect(trigger()).toBeEnabled();
      expect(trigger()).not.toHaveAttribute('aria-busy');
    });
  });

  describe('popover', () => {
    it('shows the title and exactly one option with its label and description', async () => {
      renderPicker();
      await openPopover();

      expect(screen.getAllByText('Apply to machine')).toHaveLength(2);
      const options = screen.getAllByRole('option');
      expect(options).toHaveLength(1);
      expect(options[0]).toHaveTextContent('Apply to machine');
      expect(options[0]).toHaveTextContent(
        "Copy this chatroom's team, harness and model settings to the other active chatrooms on this machine."
      );
      expect(options[0]).toBeEnabled();
      expect(screen.queryByTestId('apply-to-machine-status')).toBeNull();
      expect(screen.queryByTestId('apply-to-machine-no-settings-note')).toBeNull();
    });

    it('focuses the option on open', async () => {
      renderPicker();
      await openPopover();

      await waitFor(() => expect(screen.getByRole('option')).toHaveFocus());
    });

    it('closes the popover and asks for the dialog once when the option is selected', async () => {
      const { props } = renderPicker();
      await openPopover();

      await userEvent.click(screen.getByRole('option'));

      expect(props.onOpenDialog).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('option')).toBeNull();
    });

    it('closes on Escape and returns focus to the trigger', async () => {
      renderPicker();
      await openPopover();

      await userEvent.keyboard('{Escape}');

      await waitFor(() => expect(screen.queryByRole('option')).toBeNull());
      await waitFor(() => expect(trigger()).toHaveFocus());
    });

    it('disables the option and shows Checking chatrooms while the plan reads', async () => {
      const props = makeProps();
      const view = render(<ApplyToMachinePicker {...props} />);
      await openPopover();

      view.rerender(<ApplyToMachinePicker {...props} isLoading plan={undefined} />);

      expect(screen.getByRole('option')).toBeDisabled();
      expect(screen.getByRole('status')).toHaveTextContent('Checking chatrooms…');
      expect(trigger()).toBeDisabled();
      expect(trigger()).toHaveAttribute('aria-busy', 'true');
    });

    it('closes a disabled-option popover on Escape and returns focus to the trigger', async () => {
      const props = makeProps();
      const view = render(<ApplyToMachinePicker {...props} />);
      await openPopover();

      view.rerender(<ApplyToMachinePicker {...props} isLoading plan={undefined} />);
      await userEvent.keyboard('{Escape}');

      await waitFor(() => expect(screen.queryByRole('option')).toBeNull());
      await waitFor(() => expect(trigger()).toHaveFocus());
    });

    it('shows the no-target status and disables the option when no other chatroom uses the machine', async () => {
      renderPicker({ plan: { ...HEALTHY_PLAN, targets: [], counts: ZERO_COUNTS } });
      await openPopover();

      expect(screen.getByRole('option')).toBeDisabled();
      expect(screen.getByRole('status')).toHaveTextContent(
        'No other active chatrooms use this machine.'
      );
    });

    it('shows the all-matching status and disables the option when nothing changes', async () => {
      renderPicker({
        plan: { ...HEALTHY_PLAN, counts: { ...ZERO_COUNTS, alreadyMatching: 1 } },
      });
      await openPopover();

      expect(screen.getByRole('option')).toBeDisabled();
      expect(screen.getByRole('status')).toHaveTextContent(
        'Every other active chatroom on this machine already matches this chatroom.'
      );
    });

    it('adds the no-saved-settings note for a disabled source that will switch a team', async () => {
      renderPicker({
        plan: {
          ...HEALTHY_PLAN,
          source: { ...HEALTHY_PLAN.source, hasSavedSettings: false },
          counts: { ...ZERO_COUNTS, teamSwitched: 1 },
        },
      });
      await openPopover();

      expect(screen.getByRole('option')).toBeEnabled();
      expect(screen.getByTestId('apply-to-machine-no-settings-note')).toHaveTextContent(
        'This chatroom has no saved agent settings, so only the team will be copied.'
      );
    });

    it('omits the no-saved-settings note when the source has saved settings', async () => {
      renderPicker();
      await openPopover();

      expect(screen.queryByTestId('apply-to-machine-no-settings-note')).toBeNull();
    });
  });

  describe('mobile drawer', () => {
    it('opens the same title and option in a bottom drawer below 1024 px', async () => {
      mockIsDesktop.mockReturnValue(false);
      const { props } = renderPicker();

      await openPopover();

      expect(document.querySelector('[data-slot="drawer-content"]')).not.toBeNull();
      const title = document.querySelector('[data-slot="drawer-title"]');
      expect(title).toHaveClass('sr-only');
      expect(title).toHaveTextContent('Apply to machine');
      expect(screen.getAllByRole('option')).toHaveLength(1);
      expect(screen.getByRole('option')).toHaveTextContent('Apply to machine');

      await userEvent.click(screen.getByRole('option'));
      expect(props.onOpenDialog).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('option')).toBeNull();
    });
  });
});
