import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { PromptRecordButton } from './PromptRecordButton';

describe('PromptRecordButton', () => {
  it('exposes the exact accessible name and button type', () => {
    render(<PromptRecordButton onClick={vi.fn()} />);

    const button = screen.getByRole('button', { name: 'View system prompt' });
    expect(button).toHaveAttribute('type', 'button');
    expect(button).toHaveAttribute('data-testid', 'view-system-prompt');
    expect(button.className).toContain('focus-visible:ring-chatroom-accent');
    expect(button.className).toContain('h-7');
  });

  it('activates with Enter and Space when tab-reachable', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(<PromptRecordButton onClick={onClick} />);

    await user.tab();
    expect(screen.getByRole('button', { name: 'View system prompt' })).toHaveFocus();

    await user.keyboard('{Enter}');
    await user.keyboard(' ');
    expect(onClick).toHaveBeenCalledTimes(2);
  });

  it('runs onClick on a pointer click', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(<PromptRecordButton onClick={onClick} />);

    await user.click(screen.getByRole('button', { name: 'View system prompt' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
