import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef } from 'react';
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
});
