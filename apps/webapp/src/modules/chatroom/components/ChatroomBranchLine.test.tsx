import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { ChatroomBranchLine } from './ChatroomBranchLine';

describe('ChatroomBranchLine', () => {
  it('renders nothing when the branch is null', () => {
    const { container } = render(<ChatroomBranchLine branch={null} testId="row-branch" />);

    expect(container).toBeEmptyDOMElement();
  });

  it('renders the passive branch line with the shared classes and icon', () => {
    render(<ChatroomBranchLine branch="feat/invoices" testId="row-branch" />);

    const text = screen.getByTestId('row-branch');
    expect(text).toHaveTextContent('feat/invoices');
    expect(text).toHaveClass('min-w-0', 'flex-1', 'truncate');

    const line = text.parentElement!;
    expect(line).toHaveAttribute('aria-hidden', 'true');
    expect(line).toHaveClass(
      'flex',
      'min-w-0',
      'items-center',
      'gap-1',
      'leading-3',
      'text-[9px]',
      'font-mono',
      'uppercase',
      'tracking-wider',
      'text-chatroom-text-secondary'
    );
    expect(line).not.toHaveAttribute('role');
    expect(line).not.toHaveAttribute('tabindex');
    expect(line.querySelector('button, a, [role], [tabindex]')).toBeNull();

    const icon = line.querySelector('svg.lucide-git-branch');
    expect(icon).not.toBeNull();
    expect(icon).toHaveClass('shrink-0', 'text-chatroom-text-muted');
    expect(icon).toHaveAttribute('width', '10');
    expect(icon).toHaveAttribute('height', '10');
  });

  it('renders a composed resting label in one passive truncate span', () => {
    render(<ChatroomBranchLine branch="main (previously: feat/invoices)" testId="row-branch" />);
    const text = screen.getByTestId('row-branch');
    expect(text).toHaveTextContent('main (previously: feat/invoices)');
    expect(text).toHaveClass('min-w-0', 'flex-1', 'truncate');
    expect(text.parentElement).toHaveAttribute('aria-hidden', 'true');
    expect(text.parentElement).not.toHaveAttribute('title');
  });

  it('matches the shared passive branch line markup', () => {
    const { container } = render(<ChatroomBranchLine branch="feat/invoices" testId="row-branch" />);

    expect(container.firstElementChild).toMatchInlineSnapshot(`
      <span
        aria-hidden="true"
        class="flex min-w-0 items-center gap-1 leading-3 text-[9px] font-mono uppercase tracking-wider text-chatroom-text-secondary"
      >
        <svg
          aria-hidden="true"
          class="lucide lucide-git-branch shrink-0 text-chatroom-text-muted"
          fill="none"
          height="10"
          stroke="currentColor"
          stroke-linecap="round"
          stroke-linejoin="round"
          stroke-width="2"
          viewBox="0 0 24 24"
          width="10"
          xmlns="http://www.w3.org/2000/svg"
        >
          <line
            x1="6"
            x2="6"
            y1="3"
            y2="15"
          />
          <circle
            cx="18"
            cy="6"
            r="3"
          />
          <circle
            cx="6"
            cy="18"
            r="3"
          />
          <path
            d="M18 9a9 9 0 0 1-9 9"
          />
        </svg>
        <span
          class="min-w-0 flex-1 truncate"
          data-testid="row-branch"
        >
          feat/invoices
        </span>
      </span>
    `);
  });
});
