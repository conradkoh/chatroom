import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { MachineConfigQuickPick } from './MachineConfigQuickPick';

const DEEPSEEK_FAVORITE = {
  agentHarness: 'deepseek-sdk' as const,
  model: 'deepseek-official/deepseek-flash',
};
const OPENCODE_FAVORITE = { agentHarness: 'opencode-sdk' as const, model: 'm1' };
const CURSOR_RECOMMENDED = { agentHarness: 'cursor-sdk' as const, model: 'c1' };

function renderQuickPick(
  overrides: Partial<React.ComponentProps<typeof MachineConfigQuickPick>> = {}
) {
  const props = {
    favorites: [],
    recommended: [],
    currentHarness: null,
    currentModel: null,
    onApply: vi.fn(),
    onToggleFavorite: vi.fn(),
    onRemoveFavorite: vi.fn(),
    onMoveFavorite: vi.fn(),
    onDismissRecommended: vi.fn(),
    ...overrides,
  };
  return { ...render(<MachineConfigQuickPick {...props} />), props };
}

describe('MachineConfigQuickPick', () => {
  it('hides a deepseek-sdk favourite and keeps the original favourite index for reorder', () => {
    const { props } = renderQuickPick({ favorites: [DEEPSEEK_FAVORITE, OPENCODE_FAVORITE] });

    expect(screen.getByText('Favorites')).toBeInTheDocument();
    expect(screen.getAllByText('OpenCode (SDK)')).toHaveLength(1);
    expect(screen.queryByText('DeepSeek (SDK)')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Move up' }));
    expect(props.onMoveFavorite).toHaveBeenCalledWith(1, 0);

    fireEvent.click(screen.getByRole('button', { name: 'Move down' }));
    expect(props.onMoveFavorite).toHaveBeenCalledWith(1, 2);
  });

  it('renders nothing when only a deepseek-sdk favourite is present and there are no recommended rows', () => {
    renderQuickPick({ favorites: [DEEPSEEK_FAVORITE], recommended: [] });

    expect(screen.queryByTestId('machine-config-quick-pick')).toBeNull();
    expect(screen.queryByText('Favorites')).toBeNull();
    expect(screen.queryByText('DeepSeek (SDK)')).toBeNull();
  });

  it('hides deepseek-sdk recommended rows and keeps the main-room recommendations', () => {
    renderQuickPick({
      favorites: [DEEPSEEK_FAVORITE],
      recommended: [
        { agentHarness: 'deepseek-sdk', model: 'deepseek-official/deepseek-v4-pro' },
        CURSOR_RECOMMENDED,
      ],
    });

    expect(screen.queryByText('Favorites')).toBeNull();
    expect(screen.getByText('Recommended')).toBeInTheDocument();
    expect(screen.getAllByText('Cursor (SDK)')).toHaveLength(1);
    expect(screen.queryByText('DeepSeek (SDK)')).toBeNull();
  });
});
