import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { cn } from './utils';

import { UserReplyView } from '@/modules/chatroom/components/timeline/UserReplyView';

/**
 * Regression evidence for the label-size report on master 946586ea6.
 *
 * `chatroomLabelClassName` carries `text-label`, a custom `--text-label` size that
 * tailwind-merge did not classify as a font-size. Any `text-chatroom-*` color class in
 * the same `cn(...)` call therefore replaced it, and the element inherited its parent size.
 */
describe('cn keeps the font size beside a chatroom text color', () => {
  const RECIPE = 'text-label font-bold uppercase tracking-wider';

  it('keeps text-label when a chatroom text color follows', () => {
    expect(cn('min-w-0', RECIPE, 'text-chatroom-status-info')).toContain('text-label');
  });

  it('keeps text-label next to the muted text color', () => {
    expect(cn(`${RECIPE} text-chatroom-text-muted`, 'mb-1')).toContain('text-label');
  });

  it('keeps both text-label and the chatroom text color', () => {
    const merged = cn(RECIPE, 'text-chatroom-text-secondary');
    expect(merged).toContain('text-label');
    expect(merged).toContain('text-chatroom-text-secondary');
  });

  it('keeps text-label when the chatroom text color comes first', () => {
    const merged = cn('text-chatroom-status-info', RECIPE);
    expect(merged).toContain('text-label');
    expect(merged).toContain('text-chatroom-status-info');
  });

  it('keeps text-sm when a chatroom text color follows', () => {
    expect(
      cn('min-w-0', 'text-sm font-bold uppercase tracking-wider', 'text-chatroom-status-info')
    ).toContain('text-sm');
  });

  it('renders the Decisions heading with the section-header size', () => {
    render(
      <UserReplyView content={['Outcome.', '', '## Decisions', '- [high] Keep it.'].join('\n')} />
    );

    const heading = screen.getByRole('heading', { name: 'Decisions' });
    expect(heading).toHaveClass('text-sm');
    expect(heading).not.toHaveClass('text-label');
  });
});
