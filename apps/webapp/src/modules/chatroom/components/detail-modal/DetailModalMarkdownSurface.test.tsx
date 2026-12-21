import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { DetailModalMarkdownSurface } from './DetailModalMarkdownSurface';

describe('DetailModalMarkdownSurface', () => {
  it('applies shared modal markdown prose and scroll layout classes', () => {
    render(
      <DetailModalMarkdownSurface bodyLabel="Content" data-testid="surface">
        content
      </DetailModalMarkdownSurface>
    );
    const el = screen.getByTestId('surface');
    expect(el.className).toContain('overflow-y-auto');
    expect(el.className).toContain('p-4');
    expect(el.className).toContain('prose');
    expect(el.className).toContain('ProseMirror_pre');
  });

  it('non-interactive renders role=region with bodyLabel and tabIndex=0', () => {
    render(
      <DetailModalMarkdownSurface bodyLabel="Task content" data-testid="surface">
        content
      </DetailModalMarkdownSurface>
    );
    const surface = screen.getByRole('region', { name: 'Task content' });
    expect(surface).toHaveAttribute('tabindex', '0');
    expect(surface.className).toContain('focus-visible:ring-inset');
    expect(surface.className).toContain('focus-visible:ring-chatroom-accent');
  });

  it('interactive renders role=button with editLabel and tabIndex=0', () => {
    render(
      <DetailModalMarkdownSurface
        bodyLabel="Task content"
        editLabel="Edit task content"
        interactive
        data-testid="surface"
      >
        content
      </DetailModalMarkdownSurface>
    );
    const surface = screen.getByRole('button', { name: 'Edit task content' });
    expect(surface).toHaveAttribute('tabindex', '0');
    expect(surface.className).toContain('focus-visible:ring-inset');
    expect(surface.className).toContain('focus-visible:ring-chatroom-accent');
  });
});
