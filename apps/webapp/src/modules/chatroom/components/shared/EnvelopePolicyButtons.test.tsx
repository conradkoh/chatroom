import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { SessionPolicyButton } from './EnvelopePolicyButtons';

describe('SessionPolicyButton', () => {
  it('reflects the new-session state and its title', () => {
    render(<SessionPolicyButton isNewSession pending={false} onToggle={vi.fn()} testId="s" />);

    const button = screen.getByRole('button');
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(button).toHaveAttribute('title', 'New session enabled — click to disable.');
    expect(button).toHaveClass('text-chatroom-status-warning');
  });

  it('reflects the continue-session state and its title', () => {
    render(
      <SessionPolicyButton isNewSession={false} pending={false} onToggle={vi.fn()} testId="s" />
    );

    const button = screen.getByRole('button');
    expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(button).toHaveAttribute('title', 'New session disabled — click to enable.');
    expect(button).not.toHaveClass('text-chatroom-status-warning');
  });

  it('calls onToggle once per click', () => {
    const onToggle = vi.fn();
    render(<SessionPolicyButton isNewSession pending={false} onToggle={onToggle} testId="s" />);

    fireEvent.click(screen.getByRole('button'));

    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('is disabled and busy while pending', () => {
    render(<SessionPolicyButton isNewSession pending onToggle={vi.fn()} testId="s" />);

    const button = screen.getByRole('button');
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
  });
});
