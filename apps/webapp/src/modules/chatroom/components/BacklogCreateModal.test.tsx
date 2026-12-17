/**
 * Add Backlog Item dialog — draft save, restore, discard, and submit states.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect, useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BacklogCreateModal } from './BacklogCreateModal';
import { readBacklogDraft } from '../utils/backlogDraftStorage';

vi.mock('next/dynamic', () => ({
  default: () =>
    function MockRichTextEditor({
      value,
      onChange,
      placeholder,
      autoFocus,
      onCmdEnter,
    }: {
      value: string;
      onChange: (value: string) => void;
      placeholder?: string;
      autoFocus?: boolean | 'end';
      onCmdEnter?: () => void;
    }) {
      const textareaRef = useRef<HTMLTextAreaElement>(null);
      // TipTap focuses the editor in a timer after mount, after the modal records its return-focus target.
      useEffect(() => {
        const textarea = textareaRef.current;
        if (!textarea || !autoFocus) return;
        const timer = setTimeout(() => {
          textarea.focus();
          if (autoFocus === 'end') {
            textarea.setSelectionRange(textarea.value.length, textarea.value.length);
          }
        }, 0);
        return () => clearTimeout(timer);
      }, [autoFocus]);
      return (
        <textarea
          ref={textareaRef}
          aria-label="Backlog content"
          placeholder={placeholder}
          data-autofocus={String(autoFocus)}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') onCmdEnter?.();
          }}
        />
      );
    },
}));

const CHATROOM_ID = 'chatroom-a';
const DRAFT_KEY = 'backlog-item-draft:chatroom-a';
const FAILURE_MESSAGE = "Couldn't add backlog item. Your text is kept.";

interface Arrange {
  seed?: string;
  typed?: string;
}

function seedDraft(content: string) {
  localStorage.setItem(DRAFT_KEY, JSON.stringify({ content, updatedAt: 1 }));
}

function renderModal({
  isOpen = true,
  onSubmit,
}: { isOpen?: boolean; onSubmit?: () => Promise<void> } = {}) {
  const onClose = vi.fn();
  const submit = vi.fn(onSubmit ?? (() => Promise.resolve()));
  const view = (open: boolean) => (
    <BacklogCreateModal
      isOpen={open}
      chatroomId={CHATROOM_ID}
      onClose={onClose}
      onSubmit={submit}
    />
  );
  const { rerender } = render(view(isOpen));
  return {
    onClose,
    onSubmit: submit,
    rerender: (open: boolean) => rerender(view(open)),
  };
}

function editor() {
  return screen.getByRole('textbox', { name: 'Backlog content' });
}

/** An opener button that owns the dialog open state, so focus can return to it. */
function renderModalFromOpener() {
  function Harness() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Add to backlog
        </button>
        <BacklogCreateModal
          isOpen={open}
          chatroomId={CHATROOM_ID}
          onClose={() => setOpen(false)}
          onSubmit={() => Promise.resolve()}
        />
      </>
    );
  }
  render(<Harness />);
  return screen.getByRole('button', { name: 'Add to backlog' });
}

function typeText(text: string) {
  fireEvent.change(editor(), { target: { value: text } });
}

function clickBackdrop() {
  const backdrop = document.querySelector('[class*="bg-black/50"]');
  expect(backdrop).not.toBeNull();
  fireEvent.click(backdrop as Element);
}

const CLOSE_PATHS = [
  ['Cancel', () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))],
  ['header Close', () => fireEvent.click(screen.getByLabelText('Close'))],
  ['Escape', () => fireEvent.keyDown(window, { key: 'Escape' })],
  ['backdrop', () => clickBackdrop()],
] as const;

describe('BacklogCreateModal', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('fresh open', () => {
    it('shows the empty dialog with no draft controls', () => {
      renderModal();

      expect(editor()).toHaveAttribute('placeholder', 'Write your task description in markdown...');
      expect(editor()).toHaveValue('');
      expect(screen.queryByTestId('backlog-draft-restored')).not.toBeInTheDocument();
      expect(screen.queryByTestId('backlog-draft-discard')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Add to Backlog' })).toBeDisabled();
      expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
    });

    it('focuses the editor at the start', async () => {
      renderModal();

      expect(editor()).toHaveAttribute('data-autofocus', 'true');
      await waitFor(() => expect(document.activeElement).toBe(editor()));
    });

    it('shows Discard draft on fresh typed text and keeps the indicator off', () => {
      renderModal();

      typeText('Write the release notes');

      const discard = screen.getByTestId('backlog-draft-discard');
      expect(discard).toBeEnabled();
      expect(discard).toHaveTextContent('Discard draft');
      expect(screen.queryByTestId('backlog-draft-restored')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Add to Backlog' })).toBeEnabled();
    });

    it('hides Discard draft when all text is deleted and never shows the indicator on retype', () => {
      renderModal();

      typeText('Write the release notes');
      typeText('');
      expect(screen.queryByTestId('backlog-draft-discard')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Add to Backlog' })).toBeDisabled();

      typeText('Retext');
      expect(screen.getByTestId('backlog-draft-discard')).toBeInTheDocument();
      expect(screen.queryByTestId('backlog-draft-restored')).not.toBeInTheDocument();
    });

    it('treats whitespace-only text as no draft', () => {
      const { rerender } = renderModal();

      typeText('   \n  ');
      expect(screen.queryByTestId('backlog-draft-discard')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Add to Backlog' })).toBeDisabled();

      rerender(false);
      expect(localStorage.getItem(DRAFT_KEY)).toBeNull();

      rerender(true);
      expect(editor()).toHaveValue('');
      expect(screen.queryByTestId('backlog-draft-restored')).not.toBeInTheDocument();
      expect(screen.queryByTestId('backlog-draft-discard')).not.toBeInTheDocument();
    });
  });

  describe('restored draft', () => {
    it('restores the text with the indicator, caret at the end, and focus in the editor', async () => {
      seedDraft('Fix the onboarding copy');
      renderModal();

      expect(editor()).toHaveValue('Fix the onboarding copy');
      expect(editor()).toHaveAttribute('data-autofocus', 'end');
      await waitFor(() => expect(document.activeElement).toBe(editor()));
      expect(screen.getByTestId('backlog-draft-restored')).toHaveTextContent('Draft restored');
      expect(screen.getByTestId('backlog-draft-discard')).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Add to Backlog' })).toBeEnabled();
    });

    it('opens empty for a corrupt stored value', () => {
      localStorage.setItem(DRAFT_KEY, '{');
      renderModal();

      expect(editor()).toHaveValue('');
      expect(screen.queryByTestId('backlog-draft-restored')).not.toBeInTheDocument();
      expect(screen.queryByTestId('backlog-draft-discard')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Add to Backlog' })).toBeDisabled();
    });

    it('clears the indicator and discard control when all text is deleted', () => {
      vi.useFakeTimers();
      seedDraft('Restored text');
      renderModal();

      typeText('');
      expect(screen.queryByTestId('backlog-draft-restored')).not.toBeInTheDocument();
      expect(screen.queryByTestId('backlog-draft-discard')).not.toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(localStorage.getItem(DRAFT_KEY)).toBeNull();

      typeText('Fresh text');
      expect(screen.getByTestId('backlog-draft-discard')).toBeInTheDocument();
      expect(screen.queryByTestId('backlog-draft-restored')).not.toBeInTheDocument();
    });
  });

  describe('saving', () => {
    it('saves the draft 500 ms after the last keystroke', () => {
      vi.useFakeTimers();
      renderModal();

      typeText('Typed text');
      act(() => {
        vi.advanceTimersByTime(499);
      });
      expect(localStorage.getItem(DRAFT_KEY)).toBeNull();

      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(readBacklogDraft(CHATROOM_ID)).toBe('Typed text');
    });

    it('flushes the latest text when the dialog closes before the debounce', () => {
      vi.useFakeTimers();
      const { rerender } = renderModal();

      typeText('Typed just now');
      rerender(false);

      expect(readBacklogDraft(CHATROOM_ID)).toBe('Typed just now');
    });

    it.each(CLOSE_PATHS)('keeps the draft on %s', (_name, close) => {
      const { onClose, rerender } = renderModal();

      typeText('Keep this text');
      close();
      expect(onClose).toHaveBeenCalledTimes(1);

      rerender(false);
      expect(readBacklogDraft(CHATROOM_ID)).toBe('Keep this text');
    });
  });

  describe('discard draft', () => {
    it('opens the confirmation with focus on Keep draft and dismisses on Escape', async () => {
      seedDraft('Restored text');
      const { onClose } = renderModal();

      fireEvent.click(screen.getByTestId('backlog-draft-discard'));
      expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
      const keepDraft = screen.getByRole('button', { name: 'Keep draft' });
      await waitFor(() => expect(document.activeElement).toBe(keepDraft));

      fireEvent.keyDown(window, { key: 'Escape' });

      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
      expect(screen.getByText('Add Backlog Item')).toBeInTheDocument();
      expect(onClose).not.toHaveBeenCalled();
      expect(editor()).toHaveValue('Restored text');
      expect(readBacklogDraft(CHATROOM_ID)).toBe('Restored text');
      await waitFor(() =>
        expect(document.activeElement).toBe(screen.getByTestId('backlog-draft-discard'))
      );
    });

    it('dismisses without clearing anything when Keep draft is clicked', async () => {
      seedDraft('Restored text');
      const { onClose } = renderModal();

      fireEvent.click(screen.getByTestId('backlog-draft-discard'));
      await screen.findByRole('alertdialog');
      fireEvent.click(screen.getByRole('button', { name: 'Keep draft' }));

      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
      expect(onClose).not.toHaveBeenCalled();
      expect(editor()).toHaveValue('Restored text');
      expect(readBacklogDraft(CHATROOM_ID)).toBe('Restored text');
    });

    it('clears a restored draft and closes on Discard', async () => {
      seedDraft('Restored text');
      const { onClose, rerender } = renderModal();

      fireEvent.click(screen.getByTestId('backlog-draft-discard'));
      await screen.findByRole('alertdialog');
      fireEvent.click(screen.getByRole('button', { name: 'Discard' }));

      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(localStorage.getItem(DRAFT_KEY)).toBeNull();

      rerender(false);
      rerender(true);
      expect(editor()).toHaveValue('');
      expect(screen.queryByTestId('backlog-draft-restored')).not.toBeInTheDocument();
      expect(screen.queryByTestId('backlog-draft-discard')).not.toBeInTheDocument();
    });

    it('clears fresh typed text before the debounce has saved it', async () => {
      const { onClose, rerender } = renderModal();

      typeText('Fresh text');
      fireEvent.click(screen.getByTestId('backlog-draft-discard'));
      await screen.findByRole('alertdialog');
      fireEvent.click(screen.getByRole('button', { name: 'Discard' }));

      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
      expect(onClose).toHaveBeenCalledTimes(1);

      rerender(false);
      expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
    });

    it('clears fresh typed text that the debounce already saved', async () => {
      const { onClose } = renderModal();

      typeText('Saved text');
      await waitFor(() => expect(readBacklogDraft(CHATROOM_ID)).toBe('Saved text'));

      fireEvent.click(screen.getByTestId('backlog-draft-discard'));
      await screen.findByRole('alertdialog');
      fireEvent.click(screen.getByRole('button', { name: 'Discard' }));

      await waitFor(() => expect(localStorage.getItem(DRAFT_KEY)).toBeNull());
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('returns focus to the opener after a confirmed discard', async () => {
      const opener = renderModalFromOpener();

      // jsdom does not focus a button on click; a browser focuses the opener before the dialog opens.
      opener.focus();
      fireEvent.click(opener);
      await screen.findByRole('dialog');
      await waitFor(() => expect(editor()).toHaveFocus());
      typeText('Discard and return');
      fireEvent.click(screen.getByTestId('backlog-draft-discard'));
      await screen.findByRole('alertdialog');
      const keepDraft = screen.getByRole('button', { name: 'Keep draft' });
      await waitFor(() => expect(document.activeElement).toBe(keepDraft));
      fireEvent.click(screen.getByRole('button', { name: 'Discard' }));

      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await waitFor(() => expect(opener).toHaveFocus());
      expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
    });
  });

  describe('submit', () => {
    it('clears the draft and closes on success', async () => {
      seedDraft('Submit me');
      const { onClose, onSubmit, rerender } = renderModal();

      fireEvent.click(screen.getByRole('button', { name: 'Add to Backlog' }));

      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(onSubmit).toHaveBeenCalledWith('Submit me');
      expect(localStorage.getItem(DRAFT_KEY)).toBeNull();

      rerender(false);
      rerender(true);
      expect(editor()).toHaveValue('');
      expect(screen.queryByTestId('backlog-draft-restored')).not.toBeInTheDocument();
    });

    it('keeps the text and the draft on failure and retries', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      seedDraft('Keep me');
      let fail = true;
      let resolveRetry!: () => void;
      const { onClose, rerender } = renderModal({
        onSubmit: () =>
          fail
            ? Promise.reject(new Error('network down'))
            : new Promise<void>((resolve) => (resolveRetry = resolve)),
      });

      fireEvent.click(screen.getByRole('button', { name: 'Add to Backlog' }));

      expect(await screen.findByRole('alert')).toHaveTextContent(FAILURE_MESSAGE);
      expect(editor()).toHaveValue('Keep me');
      expect(readBacklogDraft(CHATROOM_ID)).toBe('Keep me');
      expect(onClose).not.toHaveBeenCalled();

      rerender(false);
      expect(readBacklogDraft(CHATROOM_ID)).toBe('Keep me');
      rerender(true);

      fail = false;
      fireEvent.click(screen.getByRole('button', { name: 'Add to Backlog' }));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Adding...' })).toBeDisabled();

      await act(async () => {
        resolveRetry();
      });
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
    });

    it('clears the failure when the content is edited', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      renderModal({ onSubmit: () => Promise.reject(new Error('network down')) });

      typeText('Keep me');
      fireEvent.click(screen.getByRole('button', { name: 'Add to Backlog' }));
      await screen.findByRole('alert');

      typeText('Keep me, edited');

      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('clears the failure when Dismiss is clicked', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      renderModal({ onSubmit: () => Promise.reject(new Error('network down')) });

      typeText('Keep me');
      fireEvent.click(screen.getByRole('button', { name: 'Add to Backlog' }));
      await screen.findByRole('alert');

      fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));

      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(editor()).toHaveValue('Keep me');
    });

    it('clears the failure when the dialog closes and reopens', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const { rerender } = renderModal({
        onSubmit: () => Promise.reject(new Error('network down')),
      });

      typeText('Keep me');
      fireEvent.click(screen.getByRole('button', { name: 'Add to Backlog' }));
      await screen.findByRole('alert');

      rerender(false);
      rerender(true);

      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(editor()).toHaveValue('Keep me');
      expect(readBacklogDraft(CHATROOM_ID)).toBe('Keep me');
    });

    it.each([
      ['fresh typed text', { typed: 'Fresh text' }],
      ['a restored draft', { seed: 'Restored text' }],
    ])('disables both controls while submitting %s', async (_name, arrange: Arrange) => {
      if (arrange.seed) seedDraft(arrange.seed);
      let resolveSubmit!: () => void;
      const { onSubmit } = renderModal({
        onSubmit: () => new Promise<void>((resolve) => (resolveSubmit = resolve)),
      });
      if (arrange.typed) typeText(arrange.typed);

      fireEvent.click(screen.getByRole('button', { name: 'Add to Backlog' }));

      expect(screen.getByRole('button', { name: 'Adding...' })).toBeDisabled();
      expect(screen.getByTestId('backlog-draft-discard')).toBeDisabled();
      expect(onSubmit).toHaveBeenCalledTimes(1);

      await act(async () => {
        resolveSubmit();
      });
    });
  });

  it('stays usable when localStorage.setItem throws', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    const { onClose, rerender } = renderModal();

    typeText('Typed with a full store');
    fireEvent.click(screen.getByRole('button', { name: 'Add to Backlog' }));

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(() => rerender(false)).not.toThrow();
  });
});
