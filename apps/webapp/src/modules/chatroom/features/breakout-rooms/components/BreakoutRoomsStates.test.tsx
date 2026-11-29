import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { BreakoutRoomsEmptyState } from './BreakoutRoomsEmptyState';
import { BreakoutRoomsLoadError } from './BreakoutRoomsLoadError';
import { BreakoutRoomsLoadingState } from './BreakoutRoomsLoadingState';

/** Known-good literal cascade from the design (0 / 150ms / 300ms), not derived from the code. */
const ROW_DELAY_CLASSES = ['', '[animation-delay:150ms]', '[animation-delay:300ms]'] as const;

describe('BreakoutRoomsLoadingState', () => {
  it('renders a labelled busy status region wrapping a decorative list of three rows', () => {
    render(<BreakoutRoomsLoadingState />);
    const region = screen.getByLabelText('Loading breakout rooms');

    expect(region.tagName).toBe('DIV');
    expect(region).toHaveAttribute('role', 'status');
    expect(region).toHaveAttribute('aria-busy', 'true');
    expect(region).toHaveAttribute('data-testid', 'breakout-rooms-loading');
    expect(region).toHaveClass('border-t-2', 'border-chatroom-border');

    // `role="status"` is not a permitted role on a list, so the region is the wrapper and the list
    // inside it stays a real list: decorative, hidden from assistive tech, with no orphaned items.
    const list = region.querySelector('ul');
    expect(list).not.toBeNull();
    expect(list).toHaveAttribute('aria-hidden', 'true');
    expect(list).not.toHaveAttribute('role');
    expect(list?.querySelectorAll('li')).toHaveLength(3);
    expect(screen.getAllByTestId('breakout-rooms-loading-row')).toHaveLength(3);
    expect(region.querySelectorAll('button, a, [tabindex]')).toHaveLength(0);
  });

  it('gives each row the loaded row box model and the same five columns', () => {
    render(<BreakoutRoomsLoadingState />);
    const rows = screen.getAllByTestId('breakout-rooms-loading-row');

    for (const row of rows) {
      // Same row tier as BreakoutRoomListItem: 1px border-b on the li, min-h-12 + px-3 py-2 inside.
      expect(row).toHaveClass('border-b', 'border-chatroom-border');
      const box = within(row).getByTestId('breakout-rooms-loading-box');
      expect(box).toHaveAttribute('aria-hidden', 'true');
      expect(box).toHaveClass('flex', 'min-h-12', 'items-center', 'gap-3', 'px-3', 'py-2');
      expect(
        Array.from(row.querySelectorAll('[data-part]')).map((el) => el.getAttribute('data-part'))
      ).toEqual(['dot', 'name', 'meta', 'status', 'chevron']);
      expect(row.querySelectorAll('button, a, [tabindex]')).toHaveLength(0);
    }
  });

  it('reserves an empty action gutter beside the row box', () => {
    render(<BreakoutRoomsLoadingState />);

    for (const row of screen.getAllByTestId('breakout-rooms-loading-row')) {
      const gutter = row.querySelector('div.flex.items-stretch > span');
      expect(gutter?.getAttribute('aria-hidden')).toBe('true');
      expect(gutter?.className.split(' ')).toEqual(
        expect.arrayContaining(['mr-2', 'w-8', 'shrink-0'])
      );
      expect(gutter?.childElementCount).toBe(0);
    }
  });

  it('keeps the real dot size and varies the bar widths per row', () => {
    render(<BreakoutRoomsLoadingState />);
    const rows = screen.getAllByTestId('breakout-rooms-loading-row');
    const nameWidths = ['w-2/5', 'w-1/2', 'w-1/3'];
    const metaWidths = ['w-3/5', 'w-1/2', 'w-2/3'];
    const statusWidths = ['w-14', 'w-16', 'w-12'];

    rows.forEach((row, index) => {
      const name = row.querySelector('[data-part="name"]');
      const meta = row.querySelector('[data-part="meta"]');
      const status = row.querySelector('[data-part="status"]');
      const dot = row.querySelector('[data-part="dot"]');

      expect(name?.className).toContain(nameWidths[index]);
      expect(name?.className).toMatch(/\bmax-w-/);
      expect(meta?.className).toContain(metaWidths[index]);
      expect(meta?.className).toMatch(/\bmax-w-/);
      expect(status?.className).toContain(statusWidths[index]);
      expect(status?.className).toContain('shrink-0');
      expect(dot?.className.split(' ')).toEqual(
        expect.arrayContaining(['w-1.5', 'h-1.5', 'flex-shrink-0'])
      );
    });
  });

  it('fills every block with the panel-legible token and never the shadcn muted surface', () => {
    render(<BreakoutRoomsLoadingState />);
    const blocks = screen
      .getByTestId('breakout-rooms-loading')
      .querySelectorAll('[data-slot="skeleton"]');

    expect(blocks).toHaveLength(15);
    for (const block of blocks) {
      expect(block).toHaveClass('bg-chatroom-text-muted/30', 'rounded-none', 'animate-pulse');
      expect(block).toHaveClass('motion-reduce:animate-none');
      expect(block).not.toHaveClass('bg-muted');
    }
  });

  it('cascades the pulse across rows instead of pulsing in phase', () => {
    render(<BreakoutRoomsLoadingState />);
    const rows = screen.getAllByTestId('breakout-rooms-loading-row');

    rows.forEach((row, index) => {
      const expectedDelay = ROW_DELAY_CLASSES[index];
      const blocks = Array.from(row.querySelectorAll<HTMLElement>('[data-slot="skeleton"]'));
      expect(blocks).toHaveLength(5);
      for (const block of blocks) {
        if (expectedDelay) {
          expect(block.className).toContain(expectedDelay);
        } else {
          expect(block.className).not.toContain('animation-delay');
        }
      }
    });
  });
});

describe('BreakoutRoomsEmptyState', () => {
  it('renders the exact copy and calls onCreate', async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn();
    render(<BreakoutRoomsEmptyState onCreate={onCreate} disabled={false} />);

    expect(screen.getByText('No breakout rooms yet')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Breakout rooms run separate work in their own container, with their own workspace, conversation and team. Create one to work in parallel.'
      )
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'New breakout room' }));
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it('disables the create action while availability blocks it', () => {
    render(<BreakoutRoomsEmptyState onCreate={vi.fn()} disabled />);
    expect(screen.getByRole('button', { name: 'New breakout room' })).toBeDisabled();
  });
});

describe('BreakoutRoomsLoadError', () => {
  it('renders an alert with the exact copy and a retry action', () => {
    render(<BreakoutRoomsLoadError />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Could not load breakout rooms');
    expect(alert).toHaveTextContent('Check your connection and try again.');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
