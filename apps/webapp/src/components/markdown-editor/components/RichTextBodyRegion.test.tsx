import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';

import { RichTextBodyFocusScope, RichTextBodyRegion } from './RichTextBodyRegion';

import { DOCUMENT_BODY_REGION } from '@/modules/chatroom/components/documents/documentStyles';

afterEach(() => {
  window.getSelection()?.removeAllRanges();
});

describe('RichTextBodyRegion', () => {
  it('top level renders role=region, exact aria-label, tabIndex=0, and inset focus classes', () => {
    render(
      <RichTextBodyRegion label="Message content" data-testid="body">
        body
      </RichTextBodyRegion>
    );
    const body = screen.getByRole('region', { name: 'Message content' });
    expect(body).toHaveAttribute('tabindex', '0');
    expect(body.className).toContain(
      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-chatroom-accent'
    );
  });

  it('inset=false renders outer focus classes', () => {
    render(
      <RichTextBodyRegion label="Message content" inset={false} data-testid="body">
        body
      </RichTextBodyRegion>
    );
    const body = screen.getByRole('region', { name: 'Message content' });
    expect(body.className).toContain(
      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-chatroom-accent'
    );
    expect(body.className).not.toContain('focus-visible:ring-inset');
  });

  it('role=button renders button semantics and exact aria-label', () => {
    render(
      <RichTextBodyRegion label="Edit markdown" role="button" data-testid="body">
        body
      </RichTextBodyRegion>
    );
    const body = screen.getByRole('button', { name: 'Edit markdown' });
    expect(body).toHaveAttribute('tabindex', '0');
  });

  it('R7-S1 Each read-only rich-text body is one focus stop with an accessible role and exact name', () => {
    const { container } = render(
      <RichTextBodyRegion label="Message content">
        Body text <a href="https://example.com/spec.html">spec</a>
      </RichTextBodyRegion>
    );
    const body = screen.getByRole('region', { name: 'Message content' });
    const link = screen.getByRole('link', { name: 'spec' });
    expect(body).toHaveAttribute('tabindex', '0');
    expect(container.querySelectorAll('[role="region"]')).toHaveLength(1);
    expect(body.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('R7-S3 A focused body shows the inset or outer 2px accent focus ring', () => {
    const { rerender } = render(
      <RichTextBodyRegion label="Padded body" data-testid="body">
        body
      </RichTextBodyRegion>
    );
    const padded = screen.getByTestId('body');
    expect(padded.className).toContain('focus-visible:outline-none');
    expect(padded.className).toContain('focus-visible:ring-2');
    expect(padded.className).toContain('focus-visible:ring-inset');
    expect(padded.className).toContain('focus-visible:ring-chatroom-accent');

    rerender(
      <RichTextBodyRegion label="Outer body" inset={false} data-testid="body">
        body
      </RichTextBodyRegion>
    );
    const outer = screen.getByTestId('body');
    expect(outer.className).toContain('focus-visible:ring-2');
    expect(outer.className).toContain('focus-visible:ring-chatroom-accent');
    expect(outer.className).not.toContain('focus-visible:ring-inset');
  });

  it('R7-S5 Nested bodies add no second focus stop inside an outer region', () => {
    render(
      <RichTextBodyRegion label="Outer body">
        <RichTextBodyFocusScope>
          <RichTextBodyRegion label="Inner body" inset={false}>
            inner
          </RichTextBodyRegion>
        </RichTextBodyFocusScope>
      </RichTextBodyRegion>
    );
    expect(screen.getAllByRole('region')).toHaveLength(1);
    expect(screen.getByRole('region')).toHaveAccessibleName('Outer body');
    expect(screen.queryByRole('region', { name: 'Inner body' })).not.toBeInTheDocument();
  });

  it('DOCUMENT_BODY_REGION keeps the exact shared inset focus string', () => {
    expect(DOCUMENT_BODY_REGION).toBe(
      'min-w-0 px-4 py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-chatroom-accent'
    );
  });

  it('R7-S2 Tab and Shift+Tab move focus through bodies and links in DOM order', async () => {
    const user = userEvent.setup();
    render(
      <div>
        <button type="button">before</button>
        <RichTextBodyRegion label="Message content">
          Body text <a href="https://example.com/spec.html">spec</a>
        </RichTextBodyRegion>
        <button type="button">after</button>
      </div>
    );
    const before = screen.getByRole('button', { name: 'before' });
    const region = screen.getByRole('region', { name: 'Message content' });
    const link = screen.getByRole('link', { name: 'spec' });
    const after = screen.getByRole('button', { name: 'after' });

    before.focus();
    await user.tab();
    expect(region).toHaveFocus();
    await user.tab();
    expect(link).toHaveFocus();
    await user.tab();
    expect(after).toHaveFocus();
    await user.tab({ shift: true });
    expect(link).toHaveFocus();
    await user.tab({ shift: true });
    expect(region).toHaveFocus();
  });

  it('RichTextBodyFocusScope suppresses role, tabIndex, aria-label, and focus classes', () => {
    render(
      <RichTextBodyFocusScope>
        <RichTextBodyRegion label="Inner body" data-testid="inner">
          inner
        </RichTextBodyRegion>
      </RichTextBodyFocusScope>
    );
    const inner = screen.getByTestId('inner');
    expect(inner).not.toHaveAttribute('role');
    expect(inner).not.toHaveAttribute('tabindex');
    expect(inner).not.toHaveAttribute('aria-label');
    expect(inner.className).not.toContain('focus-visible:ring-2');
  });

  it('R8-S3 Cmd/Ctrl+A on a focused body selects all text of that body only', () => {
    render(
      <div>
        <p>Outside page text</p>
        <RichTextBodyRegion label="Message content">
          <p>Body text with a link</p>
        </RichTextBodyRegion>
      </div>
    );
    const body = screen.getByRole('region', { name: 'Message content' });
    body.focus();

    const notPrevented = fireEvent.keyDown(body, { key: 'a', metaKey: true });

    expect(notPrevented).toBe(false);
    const selected = window.getSelection()?.toString() ?? '';
    expect(selected).toContain('Body text with a link');
    expect(selected).not.toContain('Outside page text');
  });
});
