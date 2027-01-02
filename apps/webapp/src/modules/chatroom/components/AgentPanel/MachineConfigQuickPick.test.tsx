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
  it('shows a deepseek-sdk favourite and keeps the original favourite index for reorder', () => {
    const { props } = renderQuickPick({ favorites: [DEEPSEEK_FAVORITE, OPENCODE_FAVORITE] });

    expect(screen.getByText('Favorites')).toBeInTheDocument();
    expect(screen.getAllByText('DeepSeek (SDK)')).toHaveLength(1);
    expect(screen.getAllByText('OpenCode (SDK)')).toHaveLength(1);

    fireEvent.click(screen.getAllByRole('button', { name: 'Move up' })[1]!);
    expect(props.onMoveFavorite).toHaveBeenCalledWith(1, 0);

    fireEvent.click(screen.getAllByRole('button', { name: 'Move down' })[1]!);
    expect(props.onMoveFavorite).toHaveBeenCalledWith(1, 2);
  });

  it('renders a deepseek-sdk favourite when it is the only row', () => {
    renderQuickPick({ favorites: [DEEPSEEK_FAVORITE], recommended: [] });

    expect(screen.getByTestId('machine-config-quick-pick')).toBeInTheDocument();
    expect(screen.getByText('Favorites')).toBeInTheDocument();
    expect(screen.getByText('DeepSeek (SDK)')).toBeInTheDocument();
  });

  it('shows deepseek-sdk recommended rows beside the other recommendations', () => {
    renderQuickPick({
      favorites: [DEEPSEEK_FAVORITE],
      recommended: [
        { agentHarness: 'deepseek-sdk', model: 'deepseek-official/deepseek-v4-pro' },
        CURSOR_RECOMMENDED,
      ],
    });

    expect(screen.getByText('Favorites')).toBeInTheDocument();
    expect(screen.getByText('Recommended')).toBeInTheDocument();
    expect(screen.getAllByText('Cursor (SDK)')).toHaveLength(1);
    expect(screen.getAllByText('DeepSeek (SDK)')).toHaveLength(2);
  });
});
