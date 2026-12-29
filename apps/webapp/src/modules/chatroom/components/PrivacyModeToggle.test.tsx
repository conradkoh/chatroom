import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { PrivacyModeToggle } from './PrivacyModeToggle';

describe('PrivacyModeToggle', () => {
  it('shows the on state with EyeOff, aria-pressed true and the off action label', () => {
    render(<PrivacyModeToggle privacyModeActive onToggle={vi.fn()} />);

    const toggle = screen.getByTestId('privacy-mode-toggle');
    expect(toggle).toHaveAttribute('type', 'button');
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(toggle).toHaveAttribute('title', 'Turn off privacy mode');
    expect(toggle).toHaveAttribute('aria-label', 'Turn off privacy mode');
    expect(toggle).toHaveClass('w-8', 'h-8');
    expect(toggle.querySelector('.lucide-eye-off')).not.toBeNull();
    expect(toggle.querySelector('.lucide-eye')).toBeNull();
  });

  it('shows the off state with Eye, aria-pressed false and the on action label', () => {
    render(<PrivacyModeToggle privacyModeActive={false} onToggle={vi.fn()} />);

    const toggle = screen.getByTestId('privacy-mode-toggle');
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(toggle).toHaveAttribute('title', 'Turn on privacy mode');
    expect(toggle).toHaveAttribute('aria-label', 'Turn on privacy mode');
    expect(toggle).toHaveClass('w-8', 'h-8');
    expect(toggle.querySelector('.lucide-eye')).not.toBeNull();
    expect(toggle.querySelector('.lucide-eye-off')).toBeNull();
  });

  it('calls onToggle once per click', () => {
    const onToggle = vi.fn();
    render(<PrivacyModeToggle privacyModeActive onToggle={onToggle} />);

    fireEvent.click(screen.getByRole('button', { name: 'Turn off privacy mode' }));
    expect(onToggle).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Turn off privacy mode' }));
    expect(onToggle).toHaveBeenCalledTimes(2);
  });
});
