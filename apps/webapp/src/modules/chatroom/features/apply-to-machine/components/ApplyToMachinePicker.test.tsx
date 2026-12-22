import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApplyToMachinePicker, type ApplyToMachinePickerProps } from './ApplyToMachinePicker';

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

function makeProps(overrides: Partial<ApplyToMachinePickerProps> = {}): ApplyToMachinePickerProps {
  return {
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

async function openPicker() {
  await userEvent.click(trigger());
  await screen.findByRole('option');
}

describe('ApplyToMachinePicker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsDesktop.mockReturnValue(true);
  });

  describe('trigger', () => {
    it('names the trigger, sets its tooltip, and renders one 12px MonitorUp icon', () => {
      renderPicker();

      expect(trigger().tagName).toBe('BUTTON');
      expect(trigger()).toHaveAttribute('aria-label', 'Apply to machine');
      expect(trigger()).toHaveAttribute('title', 'Apply to machine');
      expect(trigger()).toHaveClass('h-[29px]', 'w-[29px]', 'shrink-0');
      const icons = trigger().querySelectorAll('svg');
      expect(icons).toHaveLength(1);
      expect(icons[0]).toHaveAttribute('aria-hidden', 'true');
      expect(icons[0]).toHaveAttribute('width', '12');
      expect(icons[0]).not.toHaveClass('animate-spin');
    });

    it('is reachable by Tab', async () => {
      renderPicker();

      await userEvent.tab();

      expect(trigger()).toHaveFocus();
    });

    it('is disabled when disabled and cannot open the picker', async () => {
      renderPicker({ disabled: true });

      expect(trigger()).toBeDisabled();
      await userEvent.click(trigger());
      expect(screen.queryByRole('option')).toBeNull();
    });

    it('never renders a spinner or aria-busy', async () => {
      const props = makeProps();
      const view = render(<ApplyToMachinePicker {...props} />);
      expect(trigger()).not.toHaveAttribute('aria-busy');
      expect(document.querySelector('.animate-spin')).toBeNull();

      view.rerender(<ApplyToMachinePicker {...props} disabled />);
      expect(trigger()).not.toHaveAttribute('aria-busy');
      expect(document.querySelector('.animate-spin')).toBeNull();
    });
  });

  describe('popover', () => {
    it('shows the title and exactly one enabled option with its label and description', async () => {
      renderPicker();
      await openPicker();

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
      await openPicker();

      await waitFor(() => expect(screen.getByRole('option')).toHaveFocus());
    });

    it('closes the popover and asks for the dialog once when the option is selected', async () => {
      const { props } = renderPicker();
      await openPicker();

      await userEvent.click(screen.getByRole('option'));

      expect(props.onOpenDialog).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('option')).toBeNull();
    });

    it('closes on Escape and returns focus to the trigger', async () => {
      renderPicker();
      await openPicker();

      await userEvent.keyboard('{Escape}');

      await waitFor(() => expect(screen.queryByRole('option')).toBeNull());
      await waitFor(() => expect(trigger()).toHaveFocus());
    });
  });

  describe('mobile drawer', () => {
    it('opens the same title and option in a bottom drawer below 1024 px', async () => {
      mockIsDesktop.mockReturnValue(false);
      const { props } = renderPicker();

      await openPicker();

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
