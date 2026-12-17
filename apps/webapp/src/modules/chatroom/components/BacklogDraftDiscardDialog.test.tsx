import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { BacklogDraftDiscardDialog } from './BacklogDraftDiscardDialog';

function renderDialog() {
  const onOpenChange = vi.fn();
  const onConfirm = vi.fn();
  const finalFocusRef = createRef<HTMLButtonElement>();
  render(
    <BacklogDraftDiscardDialog
      open
      onOpenChange={onOpenChange}
      onConfirm={onConfirm}
      finalFocusRef={finalFocusRef}
    />
  );
  return { onOpenChange, onConfirm };
}

/** A controlled confirmation over a real focus target, so a dismiss restores focus. */
function renderDialogOverFocusTarget() {
  const onConfirm = vi.fn();
  const finalFocusRef = createRef<HTMLButtonElement>();

  function Harness() {
    const [open, setOpen] = useState(true);
    return (
      <>
        <button type="button" ref={finalFocusRef}>
          Discard draft
        </button>
        <BacklogDraftDiscardDialog
          open={open}
          onOpenChange={setOpen}
          onConfirm={onConfirm}
          finalFocusRef={finalFocusRef}
        />
      </>
    );
  }

  render(<Harness />);
}

describe('BacklogDraftDiscardDialog', () => {
  it('asks for confirmation with the discard copy', () => {
    renderDialog();

    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent('Discard draft?');
    expect(dialog).toHaveTextContent(
      "The text in the editor will be deleted from this chatroom's draft. This cannot be undone."
    );
  });

  it('focuses Keep draft on open', async () => {
    renderDialog();

    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Keep draft' }))
    );
  });

  it('calls onConfirm once when Discard is clicked', async () => {
    const { onConfirm } = renderDialog();

    await userEvent.click(screen.getByRole('button', { name: 'Discard' }));

    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it('dismisses without confirming when Keep draft is clicked', async () => {
    const { onOpenChange, onConfirm } = renderDialog();

    await userEvent.click(screen.getByRole('button', { name: 'Keep draft' }));

    expect(onOpenChange.mock.calls[0]?.[0]).toBe(false);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('dismisses without confirming on Escape', async () => {
    const { onOpenChange, onConfirm } = renderDialog();

    await userEvent.keyboard('{Escape}');

    expect(onOpenChange).toHaveBeenCalledTimes(1);
    expect(onOpenChange.mock.calls[0]?.[0]).toBe(false);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it.each([
    ['Keep draft', () => userEvent.click(screen.getByRole('button', { name: 'Keep draft' }))],
    ['Escape', () => userEvent.keyboard('{Escape}')],
  ])('returns focus to the final focus target on %s', async (_name, dismiss) => {
    renderDialogOverFocusTarget();

    await dismiss();

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Discard draft' })).toHaveFocus();
  });

  it.each([
    ['Keep draft', () => userEvent.click(screen.getByRole('button', { name: 'Keep draft' }))],
    ['Escape', () => userEvent.keyboard('{Escape}')],
  ])(
    'moves focus to the final focus target before the confirmation unmounts on %s',
    async (_name, dismiss) => {
      renderDialogOverFocusTarget();
      const confirmVisibleAtFocus: boolean[] = [];
      // The open confirmation hides the rest of the page from assistive tech, so read the
      // focus target by text rather than by role.
      screen.getByText('Discard draft').addEventListener('focus', () => {
        confirmVisibleAtFocus.push(screen.queryByRole('alertdialog') !== null);
      });

      await dismiss();

      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
      // A surrounding modal takes focus back when the focused element disappears, so a dismiss
      // must hand focus to the final focus target while the confirmation is still on screen.
      expect(confirmVisibleAtFocus).toEqual([true]);
    }
  );
});
