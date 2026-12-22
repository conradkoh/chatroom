import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { PromptModal } from './PromptModal';

vi.mock('@/contexts/PromptsContext', () => ({
  usePrompts: () => ({
    getAgentPrompt: (role: string) =>
      role === 'empty'
        ? undefined
        : '# Builder prompt\n\nSee [spec](https://example.com/spec.html).',
  }),
}));

describe('PromptModal preview body', () => {
  it('renders the preview body as one focusable region named Content', () => {
    render(<PromptModal isOpen onClose={vi.fn()} role="builder" />);

    const region = screen.getByRole('region', { name: 'Content' });
    expect(region).toHaveAttribute('tabindex', '0');
    expect(region.className).toContain(
      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-chatroom-accent'
    );
    expect(screen.getAllByRole('region')).toHaveLength(1);
  });

  it('renders no body region when the prompt is empty', () => {
    render(<PromptModal isOpen onClose={vi.fn()} role="empty" />);
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });
});
