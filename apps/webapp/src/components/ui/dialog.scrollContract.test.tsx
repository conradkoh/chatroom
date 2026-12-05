import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { Dialog, DialogContent, DialogScrollBody, DialogTitle } from './dialog';

vi.mock('@/hooks/useAllowTouchSelection', () => ({
  useAllowTouchSelection: vi.fn(),
}));

describe('DialogContent scroll contract (consumer classes override industrial defaults)', () => {
  it('lets consumer "flex flex-col" replace the industrial "grid" display', () => {
    render(
      <Dialog open>
        <DialogContent className="max-h-[85vh] flex flex-col min-h-0">
          <DialogTitle>Scrollable</DialogTitle>
          <DialogScrollBody>body</DialogScrollBody>
        </DialogContent>
      </Dialog>
    );
    const dialog = screen.getByRole('dialog');
    // Computed layout is not available in jsdom; the class list is the observable seam.
    expect(dialog).toHaveClass('flex', 'flex-col');
    expect(dialog).not.toHaveClass('grid');
  });

  it('lets consumer sm:max-w-* replace the industrial sm:max-w-lg', () => {
    render(
      <Dialog open>
        <DialogContent className="sm:max-w-2xl">
          <DialogTitle>Wide dialog</DialogTitle>
        </DialogContent>
      </Dialog>
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveClass('sm:max-w-2xl');
    expect(dialog).not.toHaveClass('sm:max-w-lg');
  });

  it('lets a bare consumer max-w-* replace only the base cap, not sm:max-w-lg', () => {
    render(
      <Dialog open>
        <DialogContent className="max-w-2xl">
          <DialogTitle>Bare max-w</DialogTitle>
        </DialogContent>
      </Dialog>
    );
    const dialog = screen.getByRole('dialog');
    // A bare max-w-* only applies below sm:. The caller must also pass sm:max-w-2xl to widen desktop.
    expect(dialog).toHaveClass('sm:max-w-lg');
    expect(dialog).toHaveClass('max-w-2xl');
    expect(dialog).not.toHaveClass('max-w-[calc(100%-2rem)]');
  });

  it('keeps industrial fixed and overflow-visible, and strips consumer overflow', () => {
    render(
      <Dialog open>
        <DialogContent className="flex flex-col overflow-y-auto">
          <DialogTitle>Visible dialog</DialogTitle>
        </DialogContent>
      </Dialog>
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveClass(
      'fixed',
      'border-2',
      'border-chatroom-border-strong',
      'bg-chatroom-bg-primary',
      'overflow-visible'
    );
    expect(dialog).not.toHaveClass('overflow-y-auto');
  });
});
