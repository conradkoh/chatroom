import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { PageNavigator } from './PageNavigator';

const PREV_NAME = 'Previous session page';
const JUMP_NAME = 'Jump to latest session page';
const NEXT_NAME = 'Next session page';

describe('PageNavigator', () => {
  it('renders the session accessible names and first-page boundaries', () => {
    render(
      <PageNavigator
        hasPrevPage={false}
        hasNextPage
        isOnLatestPage={false}
        onPrev={vi.fn()}
        onNext={vi.fn()}
        onJumpToLatest={vi.fn()}
      />
    );

    const prevButton = screen.getByRole('button', { name: PREV_NAME });
    const nextButton = screen.getByRole('button', { name: NEXT_NAME });
    const jumpButton = screen.getByRole('button', { name: JUMP_NAME });

    expect((prevButton as HTMLButtonElement).disabled).toBe(true);
    expect((nextButton as HTMLButtonElement).disabled).toBe(false);
    expect((jumpButton as HTMLButtonElement).disabled).toBe(false);
    expect(jumpButton.className).toContain('bg-chatroom-accent');

    // Each accessible name contains its visible label, case-insensitively.
    expect(PREV_NAME.toLowerCase()).toContain('prev');
    expect(JUMP_NAME.toLowerCase()).toContain('jump to latest');
    expect(NEXT_NAME.toLowerCase()).toContain('next');
  });

  it('does not expose the old user-message accessible names', () => {
    render(
      <PageNavigator
        hasPrevPage
        hasNextPage
        isOnLatestPage={false}
        onPrev={vi.fn()}
        onNext={vi.fn()}
        onJumpToLatest={vi.fn()}
      />
    );

    expect(screen.queryByLabelText('Previous user message')).toBeNull();
    expect(screen.queryByLabelText('Next user message')).toBeNull();
  });

  it('renders jump to latest disabled when on latest page', () => {
    render(
      <PageNavigator
        hasPrevPage
        hasNextPage={false}
        isOnLatestPage
        onPrev={vi.fn()}
        onNext={vi.fn()}
        onJumpToLatest={vi.fn()}
      />
    );

    const jumpButton = screen.getByRole('button', { name: JUMP_NAME });
    expect((jumpButton as HTMLButtonElement).disabled).toBe(true);
    expect(jumpButton.className).toContain('text-chatroom-text-muted');
    expect((screen.getByRole('button', { name: NEXT_NAME }) as HTMLButtonElement).disabled).toBe(
      true
    );
    expect((screen.getByRole('button', { name: PREV_NAME }) as HTMLButtonElement).disabled).toBe(
      false
    );
  });

  it('renders jump to latest enabled with accent styling when not on latest', () => {
    render(
      <PageNavigator
        hasPrevPage
        hasNextPage
        isOnLatestPage={false}
        onPrev={vi.fn()}
        onNext={vi.fn()}
        onJumpToLatest={vi.fn()}
      />
    );

    const jumpButton = screen.getByRole('button', { name: JUMP_NAME });
    expect((jumpButton as HTMLButtonElement).disabled).toBe(false);
    expect(jumpButton.className).toContain('bg-chatroom-accent');
  });

  it('calls each enabled control handler once on click', () => {
    const onPrev = vi.fn();
    const onNext = vi.fn();
    const onJumpToLatest = vi.fn();
    render(
      <PageNavigator
        hasPrevPage
        hasNextPage
        isOnLatestPage={false}
        onPrev={onPrev}
        onNext={onNext}
        onJumpToLatest={onJumpToLatest}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: PREV_NAME }));
    fireEvent.click(screen.getByRole('button', { name: NEXT_NAME }));
    fireEvent.click(screen.getByRole('button', { name: JUMP_NAME }));

    expect(onPrev).toHaveBeenCalledTimes(1);
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(onJumpToLatest).toHaveBeenCalledTimes(1);
  });

  it('disables all buttons when isLoading is true', () => {
    render(
      <PageNavigator
        hasPrevPage={true}
        hasNextPage={true}
        isOnLatestPage={false}
        isLoading={true}
        onPrev={vi.fn()}
        onNext={vi.fn()}
        onJumpToLatest={vi.fn()}
      />
    );

    expect(screen.getByLabelText(PREV_NAME)).toBeDisabled();
    expect(screen.getByLabelText(JUMP_NAME)).toBeDisabled();
    expect(screen.getByLabelText(NEXT_NAME)).toBeDisabled();
  });

  it('uses compact mobile height classes on nav buttons', () => {
    render(
      <PageNavigator
        hasPrevPage
        hasNextPage
        isOnLatestPage={false}
        onPrev={vi.fn()}
        onNext={vi.fn()}
        onJumpToLatest={vi.fn()}
      />
    );

    for (const name of [PREV_NAME, JUMP_NAME, NEXT_NAME]) {
      const button = screen.getByLabelText(name);
      expect(button.className).toMatch(/\bh-7\b/);
      expect(button.className).toMatch(/\bmd:h-9\b/);
    }
  });

  it('renders no page label band below the controls', () => {
    render(
      <PageNavigator
        hasPrevPage={false}
        hasNextPage
        isOnLatestPage={false}
        onPrev={vi.fn()}
        onNext={vi.fn()}
        onJumpToLatest={vi.fn()}
      />
    );

    expect(screen.queryByTestId('conversation-page-label')).toBeNull();
    expect(screen.getByTestId('conversation-page-navigator').textContent).toBe(
      'PrevJump to latestNext'
    );
  });
});
