import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { Textarea } from './textarea';

describe('Textarea', () => {
  it('uses sharp canonical chatroom field styling', () => {
    render(<Textarea aria-label="Styled" />);
    expect(screen.getByLabelText('Styled')).toHaveClass(
      'rounded-none',
      'bg-chatroom-bg-secondary',
      'border-chatroom-border',
      'text-chatroom-text-primary'
    );
  });
});
