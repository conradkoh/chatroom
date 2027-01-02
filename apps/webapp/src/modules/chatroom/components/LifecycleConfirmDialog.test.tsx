import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useRef, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getLifecycleImpacts: vi.fn(),
  complete: vi.fn(),
  useSessionQuery: vi.fn((_query: unknown, args: unknown) => {
    if (args === 'skip') return undefined;
    return mocks.getLifecycleImpacts();
  }),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: (query: unknown, args: unknown) => mocks.useSessionQuery(query, args),
  useSessionMutation: (mutation: unknown) => {
    const name = String(mutation).split('.').pop();
    if (name === 'complete') return mocks.complete;
    return vi.fn();
  },
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    chatrooms: {
      getLifecycleImpacts: 'chatrooms.getLifecycleImpacts',
      complete: 'chatrooms.complete',
    },
  },
}));

describe('LifecycleConfirmDialog', () => {
  const baseProps = {
    open: true,
    onOpenChange: vi.fn(),
    chatroomId: 'room-1' as Id<'chatroom_rooms'>,
    action: 'complete' as const,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getLifecycleImpacts.mockReturnValue({ action: 'complete', impacts: [] });
    mocks.complete.mockResolvedValue({ success: true, disabledPromptCount: 0 });
  });

  it('renders impact lines when impacts returned', async () => {
    mocks.getLifecycleImpacts.mockReturnValue({
      action: 'complete',
      impacts: [{ kind: 'scheduled_prompt', count: 2 }],
    });

    const { LifecycleConfirmDialog } = await import('./LifecycleConfirmDialog');
    render(<LifecycleConfirmDialog {...baseProps} />);

    await waitFor(() => {
      expect(screen.getByText('2 scheduled prompts will be disabled')).toBeDefined();
      expect(screen.getByText('Mark this chat as complete?')).toBeDefined();
    });
  });

  it('renders generic copy when impacts empty', async () => {
    mocks.getLifecycleImpacts.mockReturnValue({
      action: 'complete',
      impacts: [],
    });

    const { LifecycleConfirmDialog } = await import('./LifecycleConfirmDialog');
    render(<LifecycleConfirmDialog {...baseProps} />);

    await waitFor(() => {
      expect(
        screen.getByText(
          'This chat will be moved to the Completed tab. You can still view its history.'
        )
      ).toBeDefined();
    });
  });

  it('confirm calls the complete mutation', async () => {
    mocks.getLifecycleImpacts.mockReturnValue({
      action: 'complete',
      impacts: [],
    });
    mocks.complete.mockResolvedValue({ success: true, disabledPromptCount: 0 });

    const { LifecycleConfirmDialog } = await import('./LifecycleConfirmDialog');
    render(<LifecycleConfirmDialog {...baseProps} />);

    await waitFor(() => {
      expect(screen.getByText('Mark as Complete')).toBeDefined();
    });

    fireEvent.click(screen.getByText('Mark as Complete'));

    await waitFor(() => {
      expect(mocks.complete).toHaveBeenCalledWith({ chatroomId: 'room-1' });
    });
  });

  it('cancel does not call complete', async () => {
    mocks.getLifecycleImpacts.mockReturnValue({
      action: 'complete',
      impacts: [],
    });

    const { LifecycleConfirmDialog } = await import('./LifecycleConfirmDialog');
    render(<LifecycleConfirmDialog {...baseProps} />);

    await waitFor(() => {
      expect(screen.getByText('Cancel')).toBeDefined();
    });

    fireEvent.click(screen.getByText('Cancel'));
    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it('renders the four child facts and never the Completed-tab copy', async () => {
    const { LifecycleConfirmDialog } = await import('./LifecycleConfirmDialog');
    render(<LifecycleConfirmDialog {...baseProps} variant="ephemeral-child" />);

    expect(screen.getByText('Mark this ephemeral chatroom as complete?')).toBeDefined();
    expect(screen.getByText('The following applies to this chatroom:')).toBeDefined();
    for (const fact of [
      'Running agents and command runs stop. In-flight work is lost.',
      'Its copied workspace is removed.',
      'The chatroom leaves the list. Its history stays readable at its direct link.',
      'It is not moved to the Completed tab.',
    ]) {
      expect(screen.getByText(fact)).toBeDefined();
    }
    expect(screen.queryByText(/The chat will be moved to the Completed tab\./)).toBeNull();
    expect(screen.queryByText('Loading...')).toBeNull();
  });

  it('does not query lifecycle impacts for the child variant', async () => {
    const { LifecycleConfirmDialog } = await import('./LifecycleConfirmDialog');
    render(<LifecycleConfirmDialog {...baseProps} variant="ephemeral-child" />);

    expect(mocks.useSessionQuery).toHaveBeenCalledWith(expect.anything(), 'skip');
    expect(mocks.getLifecycleImpacts).not.toHaveBeenCalled();
  });

  it('keeps the child dialog open with an inline error when complete rejects', async () => {
    mocks.complete.mockRejectedValueOnce(new Error('host refused'));

    const { LifecycleConfirmDialog } = await import('./LifecycleConfirmDialog');
    render(<LifecycleConfirmDialog {...baseProps} variant="ephemeral-child" />);

    fireEvent.click(screen.getByText('Mark as Complete'));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Could not mark this chatroom as complete. Try again.'
      );
    });
    expect(screen.getByText('Mark this ephemeral chatroom as complete?')).toBeDefined();
    expect(screen.getByText('Mark as Complete')).not.toBeDisabled();
    expect(baseProps.onOpenChange).not.toHaveBeenCalled();
  });

  it('cancels the child dialog with Escape without sending a mutation', async () => {
    const { LifecycleConfirmDialog } = await import('./LifecycleConfirmDialog');
    render(<LifecycleConfirmDialog {...baseProps} variant="ephemeral-child" />);
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
    await waitFor(() =>
      expect(baseProps.onOpenChange).toHaveBeenCalledWith(
        false,
        expect.objectContaining({ reason: 'escape-key' })
      )
    );
    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it('returns focus to the supplied target after a confirmed child completion', async () => {
    mocks.complete.mockResolvedValueOnce({ success: true, disabledPromptCount: 0 });
    const { LifecycleConfirmDialog } = await import('./LifecycleConfirmDialog');
    function Harness() {
      const [open, setOpen] = useState(true);
      const target = useRef<HTMLButtonElement>(null);
      return (
        <>
          <button ref={target}>Return to the parent</button>
          <LifecycleConfirmDialog
            {...baseProps}
            open={open}
            onOpenChange={setOpen}
            variant="ephemeral-child"
            finalFocus={target}
          />
        </>
      );
    }
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Mark as Complete' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Return to the parent' })).toHaveFocus()
    );
    expect(mocks.complete).toHaveBeenCalledTimes(1);
  });

  it('disables the child Mark as Complete button and reads Marking as complete... while the mutation runs', async () => {
    mocks.complete.mockReturnValueOnce(new Promise(() => {}));

    const { LifecycleConfirmDialog } = await import('./LifecycleConfirmDialog');
    render(<LifecycleConfirmDialog {...baseProps} variant="ephemeral-child" />);

    fireEvent.click(screen.getByText('Mark as Complete'));

    await waitFor(() => {
      expect(screen.getByText('Marking as complete...')).toBeDisabled();
    });
    expect(screen.getByText('Cancel')).toBeDisabled();
  });

  it('main room: shows Loading... and disables Mark as Complete while impacts load', async () => {
    mocks.getLifecycleImpacts.mockReturnValue(undefined);

    const { LifecycleConfirmDialog } = await import('./LifecycleConfirmDialog');
    render(<LifecycleConfirmDialog {...baseProps} />);

    expect(screen.getByText('Loading...')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Mark as Complete' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).not.toBeDisabled();
  });

  it('main room: reads Marking as complete... with a stable minimum width and disables both buttons', async () => {
    mocks.complete.mockReturnValueOnce(new Promise(() => {}));

    const { LifecycleConfirmDialog } = await import('./LifecycleConfirmDialog');
    render(<LifecycleConfirmDialog {...baseProps} />);

    fireEvent.click(screen.getByRole('button', { name: 'Mark as Complete' }));

    await waitFor(() => {
      const busy = screen.getByRole('button', { name: 'Marking as complete...' });
      expect(busy).toBeDisabled();
      expect(busy).toHaveClass('min-w-[7.5rem]');
    });
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  });

  it('main room: shows the inline alert, keeps the dialog open, and retries', async () => {
    mocks.complete.mockRejectedValueOnce(new Error('offline'));
    mocks.complete.mockResolvedValueOnce({ success: true, disabledPromptCount: 0 });

    const { LifecycleConfirmDialog } = await import('./LifecycleConfirmDialog');
    render(<LifecycleConfirmDialog {...baseProps} />);

    fireEvent.click(screen.getByRole('button', { name: 'Mark as Complete' }));

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Could not mark this chatroom as complete. Try again.'
      )
    );
    expect(screen.getByTestId('complete-error')).toHaveTextContent(
      'Could not mark this chatroom as complete. Try again.'
    );
    expect(baseProps.onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Mark as Complete' })).not.toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).not.toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Mark as Complete' }));

    await waitFor(() => expect(baseProps.onOpenChange).toHaveBeenCalledWith(false));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('main room: clears the alert on close so it does not appear on reopen', async () => {
    mocks.complete.mockRejectedValueOnce(new Error('offline'));

    const { LifecycleConfirmDialog } = await import('./LifecycleConfirmDialog');
    function Harness() {
      const [open, setOpen] = useState(true);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Reopen
          </button>
          <LifecycleConfirmDialog {...baseProps} open={open} onOpenChange={setOpen} />
        </>
      );
    }
    render(<Harness />);

    fireEvent.click(screen.getByRole('button', { name: 'Mark as Complete' }));
    await waitFor(() => expect(screen.getByRole('alert')).toBeDefined());

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: 'Reopen' }));
    await waitFor(() => expect(screen.getByRole('alertdialog')).toBeDefined());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('main room: Cancel closes without completing and returns focus', async () => {
    const { LifecycleConfirmDialog } = await import('./LifecycleConfirmDialog');
    function Harness() {
      const [open, setOpen] = useState(true);
      const target = useRef<HTMLButtonElement>(null);
      return (
        <>
          <button type="button" ref={target}>
            Header trigger
          </button>
          <LifecycleConfirmDialog
            {...baseProps}
            open={open}
            onOpenChange={setOpen}
            finalFocus={target}
          />
        </>
      );
    }
    render(<Harness />);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Header trigger' })).toHaveFocus()
    );
    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it('main room: Escape closes without completing and returns focus', async () => {
    const { LifecycleConfirmDialog } = await import('./LifecycleConfirmDialog');
    function Harness() {
      const [open, setOpen] = useState(true);
      const target = useRef<HTMLButtonElement>(null);
      return (
        <>
          <button type="button" ref={target}>
            Header trigger
          </button>
          <LifecycleConfirmDialog
            {...baseProps}
            open={open}
            onOpenChange={setOpen}
            finalFocus={target}
          />
        </>
      );
    }
    render(<Harness />);

    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Header trigger' })).toHaveFocus()
    );
    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it('main room: closes and returns focus after a resolved completion', async () => {
    const { LifecycleConfirmDialog } = await import('./LifecycleConfirmDialog');
    function Harness() {
      const [open, setOpen] = useState(true);
      const target = useRef<HTMLButtonElement>(null);
      return (
        <>
          <button type="button" ref={target}>
            Header trigger
          </button>
          <LifecycleConfirmDialog
            {...baseProps}
            open={open}
            onOpenChange={setOpen}
            finalFocus={target}
          />
        </>
      );
    }
    render(<Harness />);

    fireEvent.click(screen.getByRole('button', { name: 'Mark as Complete' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Header trigger' })).toHaveFocus()
    );
    expect(mocks.complete).toHaveBeenCalledWith({ chatroomId: 'room-1' });
  });
});
