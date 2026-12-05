import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ComposerPreflightBar } from './ComposerPreflightBar';

const { mockNewSessionToggle } = vi.hoisted(() => ({ mockNewSessionToggle: vi.fn() }));

vi.mock('./PlannerNewSessionToggle', () => ({
  PlannerNewSessionToggle: (props: unknown) => {
    mockNewSessionToggle(props);
    return <div data-testid="planner-new-session-toggle" />;
  },
}));
vi.mock('../StandingInstructionsBar', () => ({
  StandingInstructionsBar: () => <div data-testid="standing-instructions-bar" />,
}));

describe('ComposerPreflightBar', () => {
  it('keeps session control and preflight status without a mode control', () => {
    render(<ComposerPreflightBar chatroomId={'room1' as never} />);
    const bar = screen.getByTestId('composer-preflight-bar');

    expect(screen.getByTestId('planner-new-session-toggle')).toBeInTheDocument();
    expect(screen.getByTestId('standing-instructions-bar')).toBeInTheDocument();
    expect(bar.querySelector('[data-testid*="mode-toggle"]')).toBeNull();
  });

  it('forwards composer focus to the new-session toggle', () => {
    const onRequestComposerFocus = vi.fn();
    render(
      <ComposerPreflightBar
        chatroomId={'room1' as never}
        onRequestComposerFocus={onRequestComposerFocus}
      />
    );

    expect(mockNewSessionToggle).toHaveBeenCalledWith(
      expect.objectContaining({ onRequestComposerFocus })
    );
  });
});
