import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useRef, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getLifecycleImpacts: vi.fn(),
  archive: vi.fn(),
  useSessionQuery: vi.fn((_query: unknown, args: unknown) => {
    if (args === 'skip') return undefined;
    return mocks.getLifecycleImpacts();
  }),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: (query: unknown, args: unknown) => mocks.useSessionQuery(query, args),
  useSessionMutation: (mutation: unknown) => {
    const name = String(mutation).split('.').pop();
    if (name === 'archive') return mocks.archive;
    return vi.fn();
  },
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    chatrooms: {
      getLifecycleImpacts: 'chatrooms.getLifecycleImpacts',
      archive: 'chatrooms.archive',
    },
  },
}));

describe('LifecycleConfirmDialog', () => {
  const baseProps = {
    open: true,
    onOpenChange: vi.fn(),
    chatroomId: 'room-1' as Id<'chatroom_rooms'>,
    action: 'archive' as const,
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders impact lines when impacts returned', async () => {
    mocks.getLifecycleImpacts.mockReturnValue({
      action: 'archive',
      impacts: [{ kind: 'scheduled_prompt', count: 2 }],
    });

    const { LifecycleConfirmDialog } = await import('./LifecycleConfirmDialog');
    render(<LifecycleConfirmDialog {...baseProps} />);

    await waitFor(() => {
      expect(screen.getByText('2 scheduled prompts will be disabled')).toBeDefined();
      expect(screen.getByText('Archive this chat?')).toBeDefined();
    });
  });

  it('renders generic copy when impacts empty', async () => {
    mocks.getLifecycleImpacts.mockReturnValue({
      action: 'archive',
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

  it('confirm calls archive mutation', async () => {
    mocks.getLifecycleImpacts.mockReturnValue({
      action: 'archive',
      impacts: [],
    });
    mocks.archive.mockResolvedValue({ success: true, disabledPromptCount: 0 });

    const { LifecycleConfirmDialog } = await import('./LifecycleConfirmDialog');
    render(<LifecycleConfirmDialog {...baseProps} />);

    await waitFor(() => {
      expect(screen.getByText('Archive')).toBeDefined();
    });

    fireEvent.click(screen.getByText('Archive'));

    await waitFor(() => {
      expect(mocks.archive).toHaveBeenCalledWith({ chatroomId: 'room-1' });
    });
  });

  it('cancel does not call archive', async () => {
    mocks.getLifecycleImpacts.mockReturnValue({
      action: 'archive',
      impacts: [],
    });

    const { LifecycleConfirmDialog } = await import('./LifecycleConfirmDialog');
    render(<LifecycleConfirmDialog {...baseProps} />);

    await waitFor(() => {
      expect(screen.getByText('Cancel')).toBeDefined();
    });

    fireEvent.click(screen.getByText('Cancel'));
    expect(mocks.archive).not.toHaveBeenCalled();
  });

  it('renders the four child facts and never the Completed-tab copy', async () => {
    const { LifecycleConfirmDialog } = await import('./LifecycleConfirmDialog');
    render(<LifecycleConfirmDialog {...baseProps} variant="ephemeral-child" />);

    expect(screen.getByText('Archive this ephemeral chatroom?')).toBeDefined();
    expect(screen.getByText('The following applies to this chatroom:')).toBeDefined();
    for (const fact of [
      'Running agents and command runs stop. In-flight work is lost.',
      'Its ephemeral machine and copied workspace are removed.',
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

  it('keeps the child dialog open with an inline error when archive rejects', async () => {
    mocks.archive.mockRejectedValueOnce(new Error('host refused'));

    const { LifecycleConfirmDialog } = await import('./LifecycleConfirmDialog');
    render(<LifecycleConfirmDialog {...baseProps} variant="ephemeral-child" />);

    fireEvent.click(screen.getByText('Archive'));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Could not archive this chatroom. Try again.'
      );
    });
    expect(screen.getByText('Archive this ephemeral chatroom?')).toBeDefined();
    expect(screen.getByText('Archive')).not.toBeDisabled();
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
    expect(mocks.archive).not.toHaveBeenCalled();
  });

  it('returns focus to the supplied target after a confirmed child archive', async () => {
    mocks.archive.mockResolvedValueOnce({ success: true, disabledPromptCount: 0 });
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
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Return to the parent' })).toHaveFocus()
    );
    expect(mocks.archive).toHaveBeenCalledTimes(1);
  });

  it('disables the child Archive button and reads Archiving... while the mutation runs', async () => {
    mocks.archive.mockReturnValueOnce(new Promise(() => {}));

    const { LifecycleConfirmDialog } = await import('./LifecycleConfirmDialog');
    render(<LifecycleConfirmDialog {...baseProps} variant="ephemeral-child" />);

    fireEvent.click(screen.getByText('Archive'));

    await waitFor(() => {
      expect(screen.getByText('Archiving...')).toBeDisabled();
    });
    expect(screen.getByText('Cancel')).toBeDisabled();
  });
});
