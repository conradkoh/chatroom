import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { BreakoutFeatureNotice } from './BreakoutFeatureNotice';

describe('BreakoutFeatureNotice', () => {
  it('explains the processes restriction and opens the parent', async () => {
    const user = userEvent.setup();
    const onOpenParent = vi.fn();
    render(<BreakoutFeatureNotice kind="processes" onOpenParent={onOpenParent} />);

    expect(screen.getByRole('status')).toHaveTextContent(
      "Commands can't run in breakout rooms. Run them in the parent chatroom."
    );
    await user.click(screen.getByRole('button', { name: 'Open parent' }));
    expect(onOpenParent).toHaveBeenCalledTimes(1);
  });

  it('explains the agentic query restriction without a parent link', () => {
    render(<BreakoutFeatureNotice kind="agentic" />);
    expect(screen.getByRole('status')).toHaveTextContent(
      "Agentic queries aren't available in breakout rooms."
    );
    expect(screen.queryByRole('button', { name: 'Open parent' })).toBeNull();
  });
});
