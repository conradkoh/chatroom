import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { StatusChecksSection } from './StatusChecksSection';
import type { CommitStatusSummary } from '../types/git';
import type { CheckRun } from '../utils/statusChecks';

function checkRun(name: string, status: string, conclusion: string | null): CheckRun {
  return { name, status, conclusion };
}

function summary(checkRuns: CheckRun[]): CommitStatusSummary {
  return { state: 'failure', checkRuns, totalCount: checkRuns.length };
}

const MIXED_RUNS: CheckRun[] = [
  checkRun('build', 'completed', 'failure'),
  checkRun('lint', 'completed', 'timed_out'),
  checkRun('docker', 'completed', 'cancelled'),
  checkRun('test', 'in_progress', null),
  checkRun('docs', 'completed', 'skipped'),
  checkRun('unit', 'completed', 'success'),
  checkRun('e2e', 'completed', 'success'),
  checkRun('typecheck', 'completed', 'success'),
  checkRun('deploy-preview', 'completed', 'success'),
  checkRun('a11y', 'completed', 'success'),
];

function successRows(): HTMLElement[] {
  return screen
    .queryAllByTestId('status-check-row')
    .filter((row) => row.dataset.bucket === 'success');
}

describe('StatusChecksSection', () => {
  it('renders nothing when status is null and not loading', () => {
    const { container } = render(<StatusChecksSection status={null} />);

    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByTestId('status-checks-section')).toBeNull();
  });

  it('renders an accessible loading skeleton with no focusable content', () => {
    render(<StatusChecksSection status={null} loading />);

    const status = screen.getByRole('status', { name: 'Loading status checks' });
    expect(status).toHaveAttribute('aria-busy', 'true');
    expect(status).toHaveAttribute('data-testid', 'status-checks-section');

    const hiddenTree = status.querySelector('[aria-hidden="true"]');
    expect(hiddenTree).not.toBeNull();
    expect(hiddenTree).toHaveTextContent('Checks');
    expect(hiddenTree?.querySelectorAll('[class*="min-h-[24px]"]')).toHaveLength(2);
    expect(status.querySelectorAll('button, a, input, select, textarea, [tabindex]')).toHaveLength(
      0
    );
    expect(screen.queryAllByTestId('status-check-row')).toHaveLength(0);
  });

  it('renders the empty message when no check runs are reported', () => {
    render(<StatusChecksSection status={summary([])} />);

    expect(screen.getByText('Checks')).toBeInTheDocument();
    expect(screen.getByText('No check runs reported')).toHaveClass(
      'px-3',
      'py-1',
      'text-[11px]',
      'leading-[14px]',
      'text-chatroom-text-muted'
    );
    expect(screen.queryByTestId('status-checks-summary')).toBeNull();
    expect(screen.queryAllByTestId('status-check-row')).toHaveLength(0);
    expect(screen.queryByTestId('status-checks-success-toggle')).toBeNull();
  });

  it('groups failure, pending, skipped, then success rows with colorized counts', () => {
    render(<StatusChecksSection status={summary(MIXED_RUNS)} />);

    const rows = screen.getAllByTestId('status-check-row');
    expect(rows.map((row) => row.dataset.bucket)).toEqual([
      'failure',
      'failure',
      'failure',
      'pending',
      'skipped',
      'success',
      'success',
      'success',
    ]);

    const summaryEl = screen.getByTestId('status-checks-summary');
    const segments = Array.from(summaryEl.children) as HTMLElement[];
    expect(segments.map((segment) => segment.textContent)).toEqual([
      '3 failed',
      '1 running',
      '1 skipped',
      '5 passed',
    ]);
    expect(segments[0]?.className).toContain('text-chatroom-status-error');
    expect(segments[1]?.className).toContain('text-chatroom-status-warning');
    expect(segments[2]?.className).toContain('text-chatroom-text-muted');
    expect(segments[3]?.className).toContain('text-chatroom-status-success');
    for (const segment of segments) {
      expect(segment.className).toContain('font-mono');
      expect(segment.className).toContain('text-[10px]');
      expect(segment.className).toContain('font-bold');
      expect(segment.className).toContain('leading-none');
    }
    expect(summaryEl.className).toContain('flex-nowrap');
    expect(summaryEl.className).toContain('gap-1.5');

    const rowTone: Record<string, string> = {
      failure: 'text-chatroom-status-error',
      pending: 'text-chatroom-status-warning',
      skipped: 'text-chatroom-text-muted',
      success: 'text-chatroom-status-success',
    };
    for (const row of rows) {
      const bucket = row.dataset.bucket ?? '';
      expect(row.querySelector('svg')?.className.baseVal ?? '').toContain(rowTone[bucket]);
    }

    expect(rows[1]).toHaveTextContent('timed_out');
    expect(rows[2]).toHaveTextContent('cancelled');
    expect(rows[3]).toHaveTextContent('in_progress');
    expect(rows[4]).toHaveTextContent('skipped');
  });

  it('shows three success rows and toggles the remaining ones', () => {
    render(<StatusChecksSection status={summary(MIXED_RUNS)} />);

    expect(successRows()).toHaveLength(3);
    const toggle = screen.getByTestId('status-checks-success-toggle');
    expect(toggle).toHaveTextContent('Show 2 more succeeded');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle.className).toContain('min-h-[32px]');

    fireEvent.click(toggle);

    expect(successRows()).toHaveLength(5);
    expect(screen.getByTestId('status-checks-success-toggle')).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    expect(screen.getByTestId('status-checks-success-toggle')).toHaveTextContent('Show fewer');

    fireEvent.click(screen.getByTestId('status-checks-success-toggle'));

    expect(successRows()).toHaveLength(3);
    expect(screen.getByTestId('status-checks-success-toggle')).toHaveTextContent(
      'Show 2 more succeeded'
    );
  });

  it('renders only the passed segment with no divider when every check succeeds', () => {
    const successes = Array.from({ length: 5 }, (_, index) =>
      checkRun(`success-${index}`, 'completed', 'success')
    );
    const { container } = render(<StatusChecksSection status={summary(successes)} />);

    const summaryEl = screen.getByTestId('status-checks-summary');
    expect(Array.from(summaryEl.children).map((node) => node.textContent)).toEqual(['5 passed']);
    expect(summaryEl.children[0]?.className).toContain('text-chatroom-status-success');
    expect(
      container.querySelectorAll('div[aria-hidden="true"].border-chatroom-border')
    ).toHaveLength(0);
    expect(successRows()).toHaveLength(3);
    expect(screen.getByTestId('status-checks-success-toggle')).toHaveTextContent(
      'Show 2 more succeeded'
    );
  });

  it('renders no toggle with three or fewer successes', () => {
    render(
      <StatusChecksSection
        status={summary([
          checkRun('unit', 'completed', 'success'),
          checkRun('e2e', 'completed', 'success'),
          checkRun('typecheck', 'completed', 'success'),
        ])}
      />
    );

    expect(screen.queryByTestId('status-checks-success-toggle')).toBeNull();
    expect(successRows()).toHaveLength(3);
    expect(screen.getByTestId('status-checks-summary')).toHaveTextContent('3 passed');
  });

  it('leaves success rows without a trailing label', () => {
    render(<StatusChecksSection status={summary([checkRun('unit', 'completed', 'success')])} />);

    const row = screen.getByTestId('status-check-row');
    expect(row).not.toHaveTextContent('success');
    expect(row.querySelectorAll('span')).toHaveLength(1);
  });

  it('clamps long names to two lines and exposes the full name as a title', () => {
    const longName = 'a-very-long-workflow-name-that-wraps-onto-a-second-line';
    render(<StatusChecksSection status={summary([checkRun(longName, 'completed', 'success')])} />);

    const nameEl = screen.getByText(longName);
    expect(nameEl.className).toContain('line-clamp-2');
    expect(nameEl.className).toContain('break-words');
    expect(nameEl).toHaveAttribute('title', longName);
  });

  it('renders the divider only when actionable rows and success rows both exist', () => {
    const { container, rerender } = render(<StatusChecksSection status={summary(MIXED_RUNS)} />);
    expect(
      container.querySelectorAll('div[aria-hidden="true"].border-chatroom-border')
    ).toHaveLength(1);

    rerender(<StatusChecksSection status={summary([checkRun('unit', 'completed', 'success')])} />);
    expect(
      container.querySelectorAll('div[aria-hidden="true"].border-chatroom-border')
    ).toHaveLength(0);
  });

  it('renders every failure row without a cap or toggle', () => {
    const failures = Array.from({ length: 12 }, (_, index) =>
      checkRun(`failure-${index}`, 'completed', 'failure')
    );
    render(<StatusChecksSection status={summary(failures)} />);

    expect(screen.getAllByTestId('status-check-row')).toHaveLength(12);
    expect(screen.queryByTestId('status-checks-success-toggle')).toBeNull();
    expect(screen.getByTestId('status-checks-summary')).toHaveTextContent('12 failed');
  });

  it('uses the inline section chrome with no nested scroll container', () => {
    render(<StatusChecksSection status={summary(MIXED_RUNS)} />);

    const section = screen.getByTestId('status-checks-section');
    expect(section.tagName).toBe('SECTION');
    expect(section.className).toContain('border-t-2');
    expect(section.className).toContain('border-chatroom-border-strong');
    expect(section.className).toContain('pt-2');
    expect(section.className).not.toMatch(/overflow-|max-h-/);

    const label = screen.getByText('Checks');
    const header = label.parentElement;
    expect(header?.className).toContain('px-3');
    expect(header?.className).toContain('py-1.5');
    expect(label.className).toContain('text-[10px]');
    expect(label.className).toContain('font-bold');
    expect(label.className).toContain('uppercase');
    expect(label.className).toContain('leading-none');
    expect(label.className).toContain('tracking-wider');

    const row = screen.getAllByTestId('status-check-row')[0];
    expect(row?.tagName).toBe('LI');
    expect(row?.className).toContain('min-h-[24px]');
    expect(row?.className).toContain('px-3');
    expect(row?.className).toContain('py-1');
    const icon = row?.querySelector('svg');
    expect(icon).not.toBeNull();
    expect(icon).toHaveAttribute('width', '12');
    expect(icon).toHaveAttribute('aria-hidden', 'true');
  });

  it('expands the success rows with the keyboard from the focused toggle', async () => {
    const user = userEvent.setup();
    render(<StatusChecksSection status={summary(MIXED_RUNS)} />);

    const toggle = screen.getByTestId('status-checks-success-toggle');
    toggle.focus();
    expect(toggle).toHaveFocus();

    await user.keyboard('{Enter}');
    expect(successRows()).toHaveLength(5);
    expect(screen.getByTestId('status-checks-success-toggle')).toHaveAttribute(
      'aria-expanded',
      'true'
    );

    await user.keyboard(' ');
    expect(successRows()).toHaveLength(3);
  });

  it('wraps the header row and aligns the summary without overflow classes', () => {
    render(<StatusChecksSection status={summary(MIXED_RUNS)} />);

    const label = screen.getByText('Checks');
    const header = label.parentElement;
    expect(header?.className).toContain('flex-wrap');
    expect(header?.className).toContain('gap-x-2');
    expect(header?.className).toContain('gap-y-0.5');

    const summaryEl = screen.getByTestId('status-checks-summary');
    expect(summaryEl.className).toContain('ml-auto');
    expect(summaryEl.className).toContain('shrink-0');
    expect(summaryEl.className).toContain('flex-nowrap');
    expect(summaryEl.className).toContain('gap-1.5');

    const headerElements = header ? [header, ...Array.from(header.querySelectorAll('*'))] : [];
    for (const element of headerElements) {
      expect(element.className).not.toContain('whitespace-nowrap');
      expect(element.className).not.toContain('overflow-hidden');
    }
  });

  it('keeps check rows non-focusable and renders the toggle as a focus-visible button', () => {
    render(<StatusChecksSection status={summary(MIXED_RUNS)} />);

    for (const row of screen.getAllByTestId('status-check-row')) {
      expect(row).not.toHaveAttribute('tabindex');
      expect(row.querySelectorAll('button, a, input, select, textarea, [tabindex]')).toHaveLength(
        0
      );
    }

    const toggle = screen.getByTestId('status-checks-success-toggle');
    expect(toggle.tagName).toBe('BUTTON');
    expect(toggle).toHaveAttribute('type', 'button');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle.className).toContain('focus-visible:bg-chatroom-bg-hover');
    expect(toggle.className).toContain('focus-visible:outline-none');
  });
});
