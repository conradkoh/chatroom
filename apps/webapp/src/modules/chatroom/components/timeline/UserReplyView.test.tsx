import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { UserReplyView } from './UserReplyView';
import { WorkspaceFileLinkProvider } from '../../context/WorkspaceFileLinkContext';

const CONTENT = [
  'Shipped the export fix. The button now recovers on retry.',
  '',
  '## Decisions',
  '- [high] Keep retry state in the client so a failed export never blocks the composer.',
  '- [low] Reused the existing retry control.',
  '',
  '## Risks',
  '- [medium] Large rooms still export slowly.',
  '- [high] The retry clears after 24 hours; re-export before then.',
  '',
  'Full report: e2eUserReplyReport000001@1',
].join('\n');

const FILE_PATH = 'apps/webapp/src/modules/chatroom/utils/parseUserReply.ts';

function renderView(content: string) {
  render(<UserReplyView content={content} />);
}

describe('UserReplyView', () => {
  it('renders outcome, decisions, risks, and citations in DOM order', () => {
    renderView(CONTENT);

    const view = screen.getByTestId('user-reply-view');
    const outcome = screen.getByTestId('user-reply-outcome');
    const decisions = screen.getByTestId('user-reply-decisions');
    const risks = screen.getByTestId('user-reply-risks');
    const citations = screen.getByTestId('user-reply-citations');

    expect(view).toBeInTheDocument();
    expect(
      outcome.compareDocumentPosition(decisions) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      decisions.compareDocumentPosition(risks) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      risks.compareDocumentPosition(citations) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(outcome).toHaveTextContent('Shipped the export fix.');
    expect(citations).toHaveTextContent('Full report: e2eUserReplyReport000001@1');
  });

  it('renders one chip per bullet with lowercase severity text', () => {
    renderView(CONTENT);

    expect(screen.getAllByTestId('severity-chip-high')).toHaveLength(2);
    expect(screen.getAllByTestId('severity-chip-medium')).toHaveLength(1);
    expect(screen.getAllByTestId('severity-chip-low')).toHaveLength(1);
    expect(screen.getAllByTestId('severity-chip-high')[0]).toHaveTextContent('high');
    expect(screen.getByTestId('severity-chip-medium')).toHaveTextContent('medium');
    expect(screen.getByTestId('severity-chip-low')).toHaveTextContent('low');
    expect(screen.getByTestId('user-reply-view')).not.toHaveTextContent('[high]');
    expect(screen.getByTestId('user-reply-view')).not.toHaveTextContent('[medium]');
    expect(screen.getByTestId('user-reply-view')).not.toHaveTextContent('[low]');
  });

  it('sorts risk bullets from high to low', () => {
    renderView(CONTENT);

    const order = Array.from(
      screen.getByTestId('user-reply-risks').querySelectorAll('[data-severity]')
    ).map((element) => element.getAttribute('data-severity'));
    expect(order).toEqual(['high', 'medium']);
  });

  it('omits the decisions panel when only Risks is present', () => {
    renderView(['Outcome.', '', '## Risks', '- [high] A risk.'].join('\n'));

    expect(screen.queryByTestId('user-reply-decisions')).not.toBeInTheDocument();
    expect(screen.getByTestId('user-reply-risks')).toBeInTheDocument();
  });

  it('renders the outcome only when there are no headings', () => {
    renderView('A plain reply with no sections.');

    expect(screen.getAllByTestId('user-reply-outcome')).toHaveLength(1);
    expect(screen.queryByTestId('user-reply-decisions')).not.toBeInTheDocument();
    expect(screen.queryByTestId('user-reply-risks')).not.toBeInTheDocument();
  });

  it('omits an empty section and never renders None.', () => {
    renderView(['Outcome.', '', '## Decisions'].join('\n'));

    expect(screen.queryByTestId('user-reply-decisions')).not.toBeInTheDocument();
    expect(screen.queryByText('None.')).not.toBeInTheDocument();
  });

  it('uses the info tone for Decisions and the warning tone for Risks', () => {
    renderView(CONTENT);

    const decisions = screen.getByRole('heading', { name: 'Decisions' });
    expect(decisions).toHaveClass('text-sm', 'text-chatroom-status-info');
    expect(decisions).not.toHaveClass('text-label');
    expect(screen.getByRole('heading', { name: 'Risks' })).toHaveClass(
      'text-sm',
      'text-chatroom-status-warning'
    );
  });

  it('uses 14px icons on both panel headers', () => {
    renderView(CONTENT);

    expect(screen.getByTestId('user-reply-decisions').querySelector('svg')).toHaveAttribute(
      'width',
      '14'
    );
    expect(screen.getByTestId('user-reply-risks').querySelector('svg')).toHaveAttribute(
      'width',
      '14'
    );
  });

  it('keeps a long unbroken token inside wrapping bullet text', () => {
    renderView(['## Risks', `- [high] ${'x'.repeat(120)}`].join('\n'));

    const row = screen.getByTestId('user-reply-risks').querySelector('[data-severity="high"]');
    const text = row?.querySelector('.prose');
    expect(row).not.toBeNull();
    expect(text).not.toBeNull();
    expect(text).toHaveClass('min-w-0', 'flex-1', 'break-words', '[overflow-wrap:anywhere]');
    expect(text).toHaveTextContent('x'.repeat(120));
  });

  it('renders a workspace path inside a bullet as the existing file link button', () => {
    const onOpenFile = vi.fn();
    render(
      <WorkspaceFileLinkProvider onOpenFile={onOpenFile}>
        <UserReplyView content={['## Decisions', `- [high] ${FILE_PATH}`].join('\n')} />
      </WorkspaceFileLinkProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: FILE_PATH }));

    expect(onOpenFile).toHaveBeenCalledWith({ filePath: FILE_PATH });
    const decisions = screen.getByTestId('user-reply-decisions');
    expect(within(decisions).getByTestId('severity-chip-high')).toBeInTheDocument();
  });
});
