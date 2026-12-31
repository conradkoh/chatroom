import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentModelPresetPicker } from './AgentModelPresetPicker';
import type { ActiveAgentModelPreset, AgentModelPresetSummary } from '../types/modelPresets';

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

const DEEP = { presetId: 'preset-deep', name: 'Deep work' } as AgentModelPresetSummary;
const FAST = { presetId: 'preset-fast', name: 'Fast' } as AgentModelPresetSummary;

const active = (preset: AgentModelPresetSummary, modified = false): ActiveAgentModelPreset =>
  ({ ...preset, modified }) as ActiveAgentModelPreset;

const SAVE_REASON = 'No agent on this workspace has a saved harness and model.';

function makeProps(overrides: Partial<Parameters<typeof AgentModelPresetPicker>[0]> = {}) {
  return {
    presets: [DEEP, FAST],
    activePreset: null,
    isLoading: false,
    unavailableReason: null,
    canSave: true,
    saveDisabledReason: SAVE_REASON,
    disabled: false,
    triggerRef: { current: null },
    onSaveNew: vi.fn(),
    onSelect: vi.fn(),
    onEdit: vi.fn(),
    onUpdateFromCurrent: vi.fn(),
    onRequestDelete: vi.fn(),
    ...overrides,
  };
}

function renderPicker(overrides: Partial<Parameters<typeof AgentModelPresetPicker>[0]> = {}) {
  const props = makeProps(overrides);
  const view = render(<AgentModelPresetPicker {...props} />);
  return { ...view, props };
}

const trigger = () => screen.getByTestId('preset-trigger');

const openPicker = async () => {
  await userEvent.click(trigger());
  await screen.findByPlaceholderText('Search presets...');
};

describe('AgentModelPresetPicker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsDesktop.mockReturnValue(true);
  });

  describe('trigger states', () => {
    it('shows the loading label on a disabled busy trigger', () => {
      renderPicker({ isLoading: true, presets: [], canSave: false });

      expect(trigger()).toHaveTextContent('Loading presets...');
      expect(trigger()).toBeDisabled();
      expect(trigger()).toHaveAttribute('aria-busy', 'true');
    });

    it('shows No preset in the muted tone and stays enabled', () => {
      renderPicker({ activePreset: null });

      expect(trigger()).toHaveTextContent('No preset');
      expect(trigger()).toBeEnabled();
      expect(trigger()).toHaveAttribute('data-modified', 'false');
      expect(within(trigger()).getByText('No preset')).toHaveClass('text-chatroom-text-muted');
    });

    it('shows the stored name exactly as typed and no modified marker', () => {
      renderPicker({ activePreset: active(DEEP) });

      expect(trigger()).toHaveTextContent('Deep work');
      expect(trigger()).toHaveAttribute('data-modified', 'false');
      expect(trigger().querySelector('.bg-chatroom-status-warning')).toBeNull();
    });

    it('shows the warning square and the modified flag', () => {
      renderPicker({ activePreset: active(DEEP, true) });

      expect(trigger()).toHaveAttribute('data-modified', 'true');
      const square = trigger().querySelector('[aria-hidden="true"]');
      expect(square).toHaveClass('w-1.5', 'h-1.5', 'bg-chatroom-status-warning');
    });

    it('disables an unavailable trigger', () => {
      renderPicker({ unavailableReason: 'No active workspace.' });

      expect(trigger()).toHaveTextContent('Presets unavailable');
      expect(trigger()).toBeDisabled();
    });

    it('keeps the label and disables the trigger while the team switch is busy', () => {
      renderPicker({ activePreset: active(DEEP), disabled: true });

      expect(trigger()).toHaveTextContent('Deep work');
      expect(trigger()).toBeDisabled();
      expect(trigger()).toHaveClass('disabled:opacity-50', 'disabled:cursor-not-allowed');
    });
  });

  describe('picker panel', () => {
    it('lists only the presets it was given and marks the active row', async () => {
      renderPicker({ activePreset: active(DEEP) });
      await openPicker();

      const rows = screen.getAllByRole('option');
      expect(rows.map((row) => row.textContent)).toEqual([
        expect.stringContaining('Deep work'),
        expect.stringContaining('Fast'),
      ]);
      expect(rows[0]).toHaveAttribute('aria-selected', 'true');
      expect(within(rows[0]!).getByText('Active')).toHaveClass('text-chatroom-status-success');
      expect(rows[1]).toHaveAttribute('aria-selected', 'false');
    });

    it('filters by name', async () => {
      renderPicker();
      await openPicker();

      await userEvent.type(screen.getByPlaceholderText('Search presets...'), 'fast');

      expect(screen.queryByText('Deep work')).toBeNull();
      expect(screen.getByRole('option', { name: /Fast/ })).toBeInTheDocument();
    });

    it('closes the picker and selects once on a row click', async () => {
      const { props } = renderPicker();
      await openPicker();

      await userEvent.click(screen.getByRole('option', { name: /Fast/ }));

      expect(props.onSelect).toHaveBeenCalledTimes(1);
      expect(props.onSelect).toHaveBeenCalledWith(FAST);
      expect(screen.queryByPlaceholderText('Search presets...')).toBeNull();
    });

    it('requests delete without selecting the row', async () => {
      const { props } = renderPicker({ activePreset: active(DEEP) });
      await openPicker();

      await userEvent.click(screen.getByRole('button', { name: 'Delete preset Fast' }));

      expect(props.onRequestDelete).toHaveBeenCalledTimes(1);
      expect(props.onRequestDelete).toHaveBeenCalledWith(FAST);
      expect(props.onSelect).not.toHaveBeenCalled();
      expect(screen.queryByPlaceholderText('Search presets...')).toBeNull();
    });

    it('edits a preset from the pencil action and closes the picker first', async () => {
      const { props } = renderPicker();
      await openPicker();

      const editButton = screen.getByTestId('preset-edit-Fast');
      expect(editButton).toHaveAttribute('aria-label', 'Edit preset Fast');
      await userEvent.click(editButton);
      expect(props.onEdit).toHaveBeenCalledTimes(1);
      expect(props.onEdit).toHaveBeenCalledWith(FAST);
      expect(props.onSelect).not.toHaveBeenCalled();
      expect(screen.queryByPlaceholderText('Search presets...')).toBeNull();
    });

    it('updates the active preset from the current configuration from the blue save icon action', async () => {
      const { props } = renderPicker({ activePreset: active(FAST) });
      await openPicker();

      const updateButtons = screen.getAllByTestId(/^preset-update-from-current-/);
      expect(updateButtons).toHaveLength(1);
      expect(screen.queryByTestId('preset-update-from-current-Deep work')).toBeNull();
      const updateButton = screen.getByTestId('preset-update-from-current-Fast');
      expect(updateButton).toHaveAttribute(
        'aria-label',
        'Update preset Fast from current configuration'
      );
      expect(updateButton).toHaveClass('text-chatroom-status-info');
      expect(updateButton.querySelector('svg')).toHaveClass('lucide-save');
      await userEvent.click(updateButton);
      expect(props.onUpdateFromCurrent).toHaveBeenCalledTimes(1);
      expect(props.onUpdateFromCurrent).toHaveBeenCalledWith(FAST);
      expect(props.onSelect).not.toHaveBeenCalled();
      expect(props.onEdit).not.toHaveBeenCalled();
      expect(screen.queryByPlaceholderText('Search presets...')).toBeNull();
    });

    it('shows no update-from-current action when no preset is active', async () => {
      renderPicker();
      await openPicker();

      expect(screen.queryAllByTestId(/^preset-update-from-current-/)).toHaveLength(0);
    });

    it('disables the update-from-current action when no current configuration can be saved', async () => {
      const { props } = renderPicker({ activePreset: active(FAST), canSave: false });
      await openPicker();

      const updateButton = screen.getByTestId('preset-update-from-current-Fast');
      expect(updateButton).toBeDisabled();
      expect(updateButton).toHaveAttribute('title', SAVE_REASON);
      await userEvent.click(updateButton);
      expect(props.onUpdateFromCurrent).not.toHaveBeenCalled();
    });

    it('offers the save action from the footer', async () => {
      const { props } = renderPicker({ presets: [] });
      await openPicker();

      expect(
        screen.getByText('No presets yet. Save the current configuration to reuse it.')
      ).toBeInTheDocument();
      await userEvent.click(screen.getByTestId('preset-save-new'));

      expect(props.onSaveNew).toHaveBeenCalledTimes(1);
    });

    it('shows the no-match copy for an unmatched search', async () => {
      renderPicker();
      await openPicker();

      await userEvent.type(screen.getByPlaceholderText('Search presets...'), 'zzz');

      expect(screen.getByText('No presets match.')).toBeInTheDocument();
    });

    it('disables save with a visible reason', async () => {
      renderPicker({ canSave: false });
      await openPicker();

      expect(screen.getByTestId('preset-save-new')).toBeDisabled();
      expect(screen.getByTestId('preset-save-disabled-reason')).toHaveTextContent(SAVE_REASON);
    });
  });

  describe('mobile drawer', () => {
    it('opens the same list in the drawer below 1024 px', async () => {
      mockIsDesktop.mockReturnValue(false);
      renderPicker({ activePreset: active(DEEP) });

      await openPicker();

      expect(screen.getAllByRole('option')).toHaveLength(2);
      expect(screen.getAllByText('Deep work').length).toBeGreaterThan(0);
    });
  });
});
