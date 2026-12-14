import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EphemeralChildRow } from './EphemeralChildRow';
import type { EphemeralChild } from './types';

const { mockRetrySetup, mockDeleteChild } = vi.hoisted(() => ({
  // The real session mutations return promises, so the doubles must too.
  mockRetrySetup: vi.fn(async () => undefined),
  mockDeleteChild: vi.fn(async () => undefined),
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    chatrooms: {
      retryEphemeralChatroom: { name: 'retryEphemeralChatroom' },
      deleteEphemeralChatroom: { name: 'deleteEphemeralChatroom' },
    },
  },
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionMutation: (ref: { name: string }) =>
    ref.name === 'retryEphemeralChatroom' ? mockRetrySetup : mockDeleteChild,
}));

function child(overrides: Partial<EphemeralChild> = {}): EphemeralChild {
  return {
    chatroomId: 'child-1' as EphemeralChild['chatroomId'],
    name: 'Alpha copy',
    type: 'ephemeral',
    phase: 'preparing',
    missingParent: false,
    createdAt: 1,
    ...overrides,
  };
}

function renderRow(overrides: Partial<EphemeralChild> = {}, onOpen = vi.fn()) {
  render(<EphemeralChildRow child={child(overrides)} onOpen={onOpen} />);
  return { onOpen };
}

describe('EphemeralChildRow', () => {
  beforeEach(() => {
    mockRetrySetup.mockClear();
    mockDeleteChild.mockClear();
  });

  it.each([
    ['preparing', 'Preparing'],
    ['starting', 'Starting'],
    ['deleting', 'Deleting'],
  ] as const)('renders %s as one word with no actions and no link', (phase, word) => {
    renderRow({ phase });

    expect(screen.getByTestId('ephemeral-child-state')).toHaveTextContent(word);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('renders a ready row as a link with only the delete action', () => {
    const { onOpen } = renderRow({ phase: 'ready' });

    const link = screen.getByRole('button', { name: 'Alpha copy' });
    fireEvent.keyDown(link, { key: 'Enter' });
    fireEvent.keyDown(link, { key: ' ' });
    expect(onOpen).toHaveBeenCalledTimes(2);

    expect(screen.getByRole('button', { name: 'Delete ephemeral chatroom' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry setup' })).toBeNull();
  });

  it('names a child that has no name yet with the fallback copy', () => {
    renderRow({ phase: 'ready', name: '' });

    expect(screen.getByRole('button', { name: 'Ephemeral chatroom' })).toBeInTheDocument();
    expect(screen.getByText('Ephemeral chatroom')).toBeInTheDocument();
  });

  it('renders a failed row with the category and step labels plus both actions', () => {
    renderRow({
      phase: 'failed',
      errorCategory: 'docker-unavailable',
      failedStep: 'prepare-image',
    });

    expect(screen.getByTestId('ephemeral-child-state')).toHaveTextContent('Failed');
    expect(screen.getByTestId('ephemeral-child-failure')).toHaveTextContent(
      'Docker unavailable · Prepare the image'
    );
    expect(screen.getByRole('button', { name: 'Retry setup' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete ephemeral chatroom' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Alpha copy' })).toBeNull();
  });

  it('renders a failed row without a step as the category label only', () => {
    renderRow({ phase: 'failed', errorCategory: 'workspace-copy-failed' });

    expect(screen.getByTestId('ephemeral-child-failure')).toHaveTextContent(
      'Workspace copy failed'
    );
  });

  it('retries a failed setup through the setup mutation', () => {
    renderRow({ phase: 'failed', errorCategory: 'docker-unavailable' });

    fireEvent.click(screen.getByRole('button', { name: 'Retry setup' }));

    expect(mockRetrySetup).toHaveBeenCalledWith({ chatroomId: 'child-1' });
    expect(mockDeleteChild).not.toHaveBeenCalled();
  });

  it('renders a delete-failed row with the mapped reason and both actions', () => {
    renderRow({ phase: 'delete-failed', deleteError: 'host-offline' });

    expect(screen.getByTestId('ephemeral-child-state')).toHaveTextContent('Delete failed');
    expect(screen.getByTestId('ephemeral-child-failure')).toHaveTextContent(
      'Host is not connected. Start it, then retry.'
    );
    expect(screen.getByRole('button', { name: 'Retry delete' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete ephemeral chatroom' })).toBeInTheDocument();
  });

  it('retries a failed delete through the delete mutation', () => {
    renderRow({ phase: 'delete-failed', deleteError: 'host-offline' });

    fireEvent.click(screen.getByRole('button', { name: 'Retry delete' }));

    expect(mockDeleteChild).toHaveBeenCalledWith({ chatroomId: 'child-1' });
    expect(mockRetrySetup).not.toHaveBeenCalled();
  });

  it('falls back for an unknown delete reason and never renders it', () => {
    renderRow({ phase: 'delete-failed', deleteError: 'raw-host-text' });

    const line = screen.getByTestId('ephemeral-child-failure');
    expect(line).toHaveTextContent('Delete failed. Try again.');
    expect(line).not.toHaveTextContent('raw-host-text');
  });

  it('asks before deleting and a cancel changes nothing', () => {
    renderRow({ phase: 'failed', errorCategory: 'workspace-copy-failed' });

    fireEvent.click(screen.getByRole('button', { name: 'Delete ephemeral chatroom' }));
    expect(screen.getByText('Delete ephemeral chatroom?')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Its machine and copied workspace are removed from the host. This cannot be undone.'
      )
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(mockDeleteChild).not.toHaveBeenCalled();
  });

  it('confirms one delete call for a ready child', () => {
    renderRow({ phase: 'ready' });

    fireEvent.click(screen.getByRole('button', { name: 'Delete ephemeral chatroom' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete chatroom' }));

    expect(mockDeleteChild).toHaveBeenCalledTimes(1);
    expect(mockDeleteChild).toHaveBeenCalledWith({ chatroomId: 'child-1' });
  });

  it('returns focus to the given element after a confirmed delete', async () => {
    const target = document.createElement('button');
    document.body.append(target);

    render(
      <EphemeralChildRow
        child={child({ phase: 'ready' })}
        onOpen={vi.fn()}
        finalFocus={{ current: target }}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Delete ephemeral chatroom' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete chatroom' }));

    await waitFor(() => expect(target).toHaveFocus());
    target.remove();
  });

  it('keeps the dialog restore when the user cancels', async () => {
    const target = document.createElement('button');
    document.body.append(target);

    render(
      <EphemeralChildRow
        child={child({ phase: 'ready' })}
        onOpen={vi.fn()}
        finalFocus={{ current: target }}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Delete ephemeral chatroom' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByText('Delete ephemeral chatroom?')).toBeNull());
    expect(target).not.toHaveFocus();
    target.remove();
  });

  it('confirms one retry call for a delete-failed child', () => {
    renderRow({ phase: 'delete-failed', deleteError: 'host-lost' });

    fireEvent.click(screen.getByRole('button', { name: 'Delete ephemeral chatroom' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete chatroom' }));

    expect(mockDeleteChild).toHaveBeenCalledTimes(1);
    expect(mockDeleteChild).toHaveBeenCalledWith({ chatroomId: 'child-1' });
  });

  it.each([
    ['git-missing', 'Git is not installed on the host'],
    ['gh-missing', 'GitHub CLI is not installed on the host'],
    ['gh-unauthenticated', 'GitHub CLI is not signed in on the host'],
    ['gh-check-failed', 'Host GitHub sign-in could not be used'],
  ] as const)('renders the %s warning label on a ready row', (code, label) => {
    renderRow({ phase: 'ready', credentialWarning: code });

    expect(screen.getByTestId('ephemeral-child-credential-warning')).toHaveTextContent(label);
  });

  it('renders the warning while starting without actions or navigation', () => {
    renderRow({ phase: 'starting', credentialWarning: 'gh-missing' });

    expect(screen.getByTestId('ephemeral-child-credential-warning')).toHaveTextContent(
      'GitHub CLI is not installed on the host'
    );
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByTestId('ephemeral-child-failure')).toBeNull();
  });

  it('hides the warning for preparing, deleting and delete-failed', () => {
    for (const phase of ['preparing', 'deleting', 'delete-failed'] as const) {
      render(
        <EphemeralChildRow
          child={child({
            phase,
            credentialWarning: 'gh-missing',
            ...(phase === 'delete-failed' ? { deleteError: 'host-offline' } : {}),
          })}
          onOpen={vi.fn()}
        />
      );
      expect(screen.queryByTestId('ephemeral-child-credential-warning')).toBeNull();
      cleanup();
    }
  });

  it('shows only the failure line when a failed row also carries a code', () => {
    renderRow({
      phase: 'failed',
      errorCategory: 'docker-unavailable',
      credentialWarning: 'git-missing',
    });

    expect(screen.getByTestId('ephemeral-child-failure')).toHaveTextContent('Docker unavailable');
    expect(screen.queryByTestId('ephemeral-child-credential-warning')).toBeNull();
    expect(screen.queryByText('Git is not installed on the host')).toBeNull();
  });

  it('never renders the raw code', () => {
    renderRow({ phase: 'ready', credentialWarning: 'gh-unauthenticated' });

    const line = screen.getByTestId('ephemeral-child-credential-warning');
    expect(line).not.toHaveTextContent('gh-unauthenticated');
  });

  it('keeps the ready row name and activation, and joins the warning as its description', () => {
    const { onOpen } = renderRow({ phase: 'ready', credentialWarning: 'gh-missing' });

    const row = screen.getByRole('button', { name: 'Alpha copy' });
    expect(row).toHaveAccessibleDescription('GitHub CLI is not installed on the host');

    fireEvent.keyDown(row, { key: 'Enter' });
    expect(onOpen).toHaveBeenCalledTimes(1);

    // The row and its delete action, and no third tab stop.
    expect(screen.getAllByRole('button')).toHaveLength(2);
    expect(screen.getByTestId('ephemeral-child-credential-warning')).not.toHaveAttribute(
      'tabindex'
    );
  });

  it('adds the same metadata line in both densities without touching the row box', () => {
    renderRow({ phase: 'ready', credentialWarning: 'gh-missing' });
    expect(screen.getByTestId('ephemeral-child-row').firstElementChild).toHaveClass('py-1.5');
    expect(screen.getByTestId('ephemeral-child-credential-warning')).toHaveClass(
      'pl-3',
      'pr-3',
      'pb-1.5',
      'text-[9px]',
      'truncate'
    );

    cleanup();
    render(
      <EphemeralChildRow
        child={child({ phase: 'ready', credentialWarning: 'gh-missing' })}
        onOpen={vi.fn()}
        density="panel"
      />
    );
    expect(screen.getByTestId('ephemeral-child-row').firstElementChild).toHaveClass('min-h-14');
    expect(screen.getByTestId('ephemeral-child-credential-warning')).toHaveClass(
      'px-4',
      'pb-2',
      'text-[11px]',
      'line-clamp-2'
    );
  });

  it('defaults to the nested density', () => {
    renderRow({ phase: 'ready' });

    expect(screen.getByTestId('ephemeral-child-row')).toHaveAttribute('data-density', 'nested');
  });

  it('renders the panel density with a 56px row and 44px actions', () => {
    render(
      <EphemeralChildRow child={child({ phase: 'ready' })} onOpen={vi.fn()} density="panel" />
    );

    const row = screen.getByTestId('ephemeral-child-row');
    expect(row).toHaveAttribute('data-density', 'panel');
    expect(row.firstElementChild).toHaveClass('min-h-14');
    expect(screen.getByRole('button', { name: 'Delete ephemeral chatroom' })).toHaveClass(
      'h-11',
      'w-11'
    );
  });

  it('keeps the same confirm and mutation behaviour in the panel density', () => {
    render(
      <EphemeralChildRow child={child({ phase: 'ready' })} onOpen={vi.fn()} density="panel" />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Delete ephemeral chatroom' }));
    expect(screen.getByText('Delete ephemeral chatroom?')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Delete chatroom' }));

    expect(mockDeleteChild).toHaveBeenCalledTimes(1);
    expect(mockDeleteChild).toHaveBeenCalledWith({ chatroomId: 'child-1' });
  });
});
