import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SetupPresetSection, type SetupPresetSectionProps } from './SetupPresetSection';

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

const DEEP = { presetId: 'preset-deep', name: 'Deep work' };
const FAST = { presetId: 'preset-fast', name: 'Fast' };

function makeProps(overrides: Partial<SetupPresetSectionProps> = {}): SetupPresetSectionProps {
  return {
    state: 'ready',
    presets: [DEEP, FAST],
    triggerLabel: 'No preset',
    appliedPresetId: null,
    modified: false,
    isApplyingPlan: false,
    applyingName: null,
    disabled: false,
    unavailableReason: null,
    summary: null,
    onSelectPreset: vi.fn(),
    onRetryPlan: vi.fn(),
    onDismissPlan: vi.fn(),
    ...overrides,
  };
}

function renderSection(overrides: Partial<SetupPresetSectionProps> = {}) {
  const props = makeProps(overrides);
  const view = render(<SetupPresetSection {...props} />);
  return { ...view, props };
}

const trigger = () => screen.getByTestId('preset-trigger');

async function openPicker() {
  await userEvent.click(trigger());
  await screen.findByPlaceholderText('Search presets...');
}

describe('SetupPresetSection states', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsDesktop.mockReturnValue(true);
  });

  it('shows a disabled busy trigger with exact text Loading presets... in the loading state', () => {
    renderSection({ state: 'loading', triggerLabel: 'Loading presets...', presets: [] });
    expect(trigger()).toHaveTextContent('Loading presets...');
    expect(trigger()).toBeDisabled();
    expect(trigger()).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('setup-preset-section')).toBeInTheDocument();
  });

  it('shows a disabled trigger with exact text Presets unavailable and renders the reason verbatim', () => {
    const reason = 'No active workspace. Open a workspace to use model presets.';
    renderSection({
      state: 'unavailable',
      triggerLabel: 'Presets unavailable',
      unavailableReason: reason,
      presets: [],
    });
    expect(trigger()).toHaveTextContent('Presets unavailable');
    expect(trigger()).toBeDisabled();
    expect(trigger()).toHaveAttribute('title', reason);
    expect(screen.getByTestId('setup-preset-unavailable')).toHaveTextContent(reason);
  });

  it('shows enabled No preset with the exact empty helper text when the preset list is empty', () => {
    renderSection({ presets: [] });
    expect(trigger()).toHaveTextContent('No preset');
    expect(trigger()).toBeEnabled();
    expect(screen.getByTestId('setup-preset-empty')).toHaveTextContent(
      'No presets for this machine and team yet. Set a harness and model for each agent below.'
    );
  });

  it('shows the applying status while a plan load is pending', () => {
    renderSection({
      triggerLabel: 'Deep work',
      isApplyingPlan: true,
      applyingName: 'Deep work',
    });
    expect(trigger()).toBeDisabled();
    expect(screen.getByTestId('setup-preset-applying')).toHaveTextContent(
      'Applying "Deep work"...'
    );
  });

  it('shows the applied name with data-modified false, then the warning square when modified', () => {
    const { rerender } = renderSection({
      triggerLabel: 'Deep work',
      appliedPresetId: DEEP.presetId,
    });
    expect(trigger()).toHaveTextContent('Deep work');
    expect(trigger()).toHaveAttribute('data-modified', 'false');
    expect(trigger().querySelector('.bg-chatroom-status-warning')).toBeNull();

    rerender(
      <SetupPresetSection
        {...makeProps({
          triggerLabel: 'Deep work',
          appliedPresetId: DEEP.presetId,
          modified: true,
        })}
      />
    );
    expect(trigger()).toHaveAttribute('data-modified', 'true');
    const square = trigger().querySelector('[aria-hidden="true"]');
    expect(square).toHaveClass('w-1.5', 'h-1.5', 'bg-chatroom-status-warning');
  });

  it('renders the summary paragraph with data-tone and exact message, plus Retry only in its state', async () => {
    const { props } = renderSection({
      triggerLabel: 'Deep work',
      appliedPresetId: DEEP.presetId,
      summary: {
        tone: 'error',
        message: 'Could not load preset "Deep work".',
        action: 'retry',
      },
    });
    const summary = screen.getByTestId('setup-preset-summary');
    expect(summary).toHaveAttribute('data-tone', 'error');
    expect(summary).toHaveTextContent('Could not load preset "Deep work".');
    await userEvent.click(screen.getByTestId('setup-preset-retry'));
    expect(props.onRetryPlan).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('setup-preset-dismiss')).toBeNull();
  });

  it('renders Dismiss only in the plan-gone state', async () => {
    const { props } = renderSection({
      triggerLabel: 'Deep work',
      summary: {
        tone: 'error',
        message: 'Preset "Deep work" is no longer available.',
        action: 'dismiss',
      },
    });
    expect(screen.getByTestId('setup-preset-summary')).toHaveTextContent(
      'Preset "Deep work" is no longer available.'
    );
    await userEvent.click(screen.getByTestId('setup-preset-dismiss'));
    expect(props.onDismissPlan).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('setup-preset-retry')).toBeNull();
  });
});

describe('SetupPresetSection picker panel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsDesktop.mockReturnValue(true);
  });

  it('opens the panel and shows exact empty copy with zero presets', async () => {
    renderSection({ presets: [] });
    await openPicker();
    expect(screen.getByText('No presets for this machine and team.')).toBeInTheDocument();
  });

  it('lists given presets only, marks the setup-applied row Active, and has no save edit or delete controls', async () => {
    renderSection({ appliedPresetId: DEEP.presetId, triggerLabel: 'Deep work' });
    await openPicker();

    const rows = screen.getAllByRole('option');
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining('Deep work'),
      expect.stringContaining('Fast'),
    ]);
    expect(within(rows[0]!).getByText('Active')).toHaveClass('text-chatroom-status-success');
    expect(document.querySelector('[data-testid="preset-save-new"]')).toBeNull();
    expect(document.querySelector('[data-testid^="preset-edit-"]')).toBeNull();
    expect(document.querySelector('[data-testid^="preset-delete-"]')).toBeNull();
  });

  it('filters rows by the search input and shows No presets match. for an unmatched search', async () => {
    renderSection();
    await openPicker();
    await userEvent.type(screen.getByPlaceholderText('Search presets...'), 'fast');
    expect(screen.queryByText('Deep work')).toBeNull();
    expect(screen.getByRole('option', { name: /Fast/ })).toBeInTheDocument();

    await userEvent.clear(screen.getByPlaceholderText('Search presets...'));
    await userEvent.type(screen.getByPlaceholderText('Search presets...'), 'zzz');
    expect(screen.getByText('No presets match.')).toBeInTheDocument();
  });

  it('closes the picker and calls onSelectPreset once with the picked preset on row click', async () => {
    const { props } = renderSection();
    await openPicker();
    await userEvent.click(screen.getByRole('option', { name: /Fast/ }));
    expect(props.onSelectPreset).toHaveBeenCalledTimes(1);
    expect(props.onSelectPreset).toHaveBeenCalledWith(FAST);
    expect(screen.queryByPlaceholderText('Search presets...')).toBeNull();
  });

  it('opens the same list in the drawer below 1024px when mockIsDesktop returns false', async () => {
    mockIsDesktop.mockReturnValue(false);
    renderSection();
    await openPicker();
    expect(screen.getAllByRole('option')).toHaveLength(2);
    expect(screen.getAllByText('Deep work').length).toBeGreaterThan(0);
  });
});
