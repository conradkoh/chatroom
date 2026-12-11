/**
 * RunInChatroomPicker — the listing, the current mark, the create gate and
 * every list state.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PickerFallback, RunInChatroomPicker } from './RunInChatroomPicker';

interface ListingRow {
  _id: Id<'chatroom_rooms'>;
  name?: string;
  teamName?: string;
  lastActivityAt?: number;
  status: string;
  type?: 'main' | 'ephemeral';
}

let listing: ListingRow[] | undefined;
let host: { connected: boolean; hostCount: number } | undefined;

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: (ref: unknown) => {
    if (ref === 'chatrooms:listByUser') return listing;
    if (ref === 'ephemeralStarts:hasConnectedHost') return host;
    return undefined;
  },
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    chatrooms: { listByUser: 'chatrooms:listByUser' },
    ephemeralStarts: { hasConnectedHost: 'ephemeralStarts:hasConnectedHost' },
  },
}));

const HOME = 'room-home' as Id<'chatroom_rooms'>;

function row(id: string, name: string, overrides: Partial<ListingRow> = {}): ListingRow {
  return {
    _id: id as Id<'chatroom_rooms'>,
    name,
    teamName: 'Engineering',
    status: 'active',
    type: 'main',
    ...overrides,
  };
}

function Harness({
  onSelect,
  onCreate = vi.fn(),
  creating = false,
  runError = null,
}: {
  onSelect?: (id: Id<'chatroom_rooms'>) => void;
  onCreate?: () => void;
  creating?: boolean;
  runError?: string | null;
}) {
  const [selectedId, setSelectedId] = useState<Id<'chatroom_rooms'> | null>(null);
  return (
    <RunInChatroomPicker
      chatroomId={HOME}
      selectedId={selectedId}
      onSelect={(id) => {
        setSelectedId(id);
        onSelect?.(id);
      }}
      onCancel={vi.fn()}
      onRun={vi.fn()}
      onCreate={onCreate}
      creating={creating}
      runError={runError}
    />
  );
}

beforeEach(() => {
  listing = [row('room-home', 'Alpha'), row('room-b', 'Bravo')];
  host = { connected: true, hostCount: 1 };
});

describe('RunInChatroomPicker', () => {
  it('lists active main chatrooms in listing order and filters the rest', () => {
    listing = [
      row('room-home', 'Alpha'),
      row('room-b', 'Bravo'),
      row('room-e', 'Ephemeral child', { type: 'ephemeral' }),
      row('room-done', 'Completed room', { status: 'completed' }),
    ];
    render(<Harness />);

    expect(screen.getByRole('radio', { name: /Alpha/ })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Bravo/ })).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: /Ephemeral child/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: /Completed room/ })).not.toBeInTheDocument();
    const radios = screen.getAllByRole('radio');
    expect(radios.map((radio) => (radio as HTMLInputElement).value)).toEqual([
      'room-home',
      'room-b',
    ]);
  });

  it('marks the home chatroom Current and preselects it', async () => {
    render(<Harness />);

    expect(screen.getByTestId('run-current-tag')).toHaveTextContent('Current');
    await waitFor(() => expect(screen.getByRole('radio', { name: /Alpha/ })).toBeChecked());
    expect(screen.getByRole('radio', { name: /Bravo/ })).not.toBeChecked();
  });

  it('preselects the first row when the home chatroom is unavailable', async () => {
    listing = [row('room-b', 'Bravo'), row('room-c', 'Charlie')];
    render(<Harness />);

    expect(screen.queryByTestId('run-current-tag')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('radio', { name: /Bravo/ })).toBeChecked());
  });

  it('keeps the user choice when the listing changes after preselection', async () => {
    const { rerender } = render(<Harness />);
    await waitFor(() => expect(screen.getByRole('radio', { name: /Alpha/ })).toBeChecked());

    fireEvent.click(screen.getByRole('radio', { name: /Bravo/ }));
    expect(screen.getByRole('radio', { name: /Bravo/ })).toBeChecked();

    listing = [row('room-b', 'Bravo'), row('room-home', 'Alpha'), row('room-c', 'Charlie')];
    rerender(<Harness />);
    expect(screen.getByRole('radio', { name: /Bravo/ })).toBeChecked();
  });

  it('shows four skeleton rows and disables Run while the listing loads', () => {
    listing = undefined;
    render(<Harness />);

    expect(screen.getByTestId('run-picker-loading')).toBeInTheDocument();
    expect(screen.getByTestId('run-confirm')).toBeDisabled();
  });

  it('shows the empty state and disables Run when no main chatroom exists', () => {
    listing = [];
    render(<Harness />);

    expect(screen.getByTestId('run-picker-empty')).toHaveTextContent('No chatroom available');
    expect(screen.getByTestId('run-confirm')).toBeDisabled();
  });

  it('shows the list-error fallback with retry and a disabled Run', () => {
    const onRetry = vi.fn();
    render(<PickerFallback onRetry={onRetry} onCancel={vi.fn()} />);

    expect(screen.getByTestId('run-picker-error')).toHaveTextContent('Could not load chatrooms');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('run-confirm')).toBeDisabled();
  });

  it('checks host presence before enabling the create row', () => {
    host = undefined;
    const { rerender } = render(<Harness />);
    expect(screen.getByTestId('run-create-ephemeral')).toBeDisabled();
    expect(screen.getByText('Checking for a fleet host…')).toBeInTheDocument();

    host = { connected: false, hostCount: 0 };
    rerender(<Harness />);
    expect(screen.getByTestId('run-create-ephemeral')).toBeDisabled();
    expect(
      screen.getByText('No fleet host is connected. Start the fleet daemon on a host.')
    ).toBeInTheDocument();

    host = { connected: true, hostCount: 1 };
    rerender(<Harness />);
    expect(screen.getByTestId('run-create-ephemeral')).toBeEnabled();
    expect(screen.getByText('Creates a disposable chatroom for this item.')).toBeInTheDocument();
  });

  it('calls onCreate once even when the row is clicked twice', () => {
    const onCreate = vi.fn();
    function CreateHarness() {
      const [creating, setCreating] = useState(false);
      return (
        <Harness
          creating={creating}
          onCreate={() => {
            onCreate();
            setCreating(true);
          }}
        />
      );
    }
    render(<CreateHarness />);
    const createRow = screen.getByTestId('run-create-ephemeral');

    fireEvent.click(createRow);
    fireEvent.click(createRow);

    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('run-create-ephemeral')).toBeDisabled();
  });

  it('reports a selected chatroom that disappears from the listing', async () => {
    const { rerender } = render(<Harness />);
    await waitFor(() => expect(screen.getByRole('radio', { name: /Alpha/ })).toBeChecked());
    fireEvent.click(screen.getByRole('radio', { name: /Bravo/ }));

    listing = [row('room-home', 'Alpha')];
    rerender(<Harness />);

    expect(screen.getByTestId('run-unavailable')).toHaveTextContent(
      'That chatroom is no longer available. Choose another.'
    );
    expect(screen.getByTestId('run-confirm')).toBeDisabled();
  });

  it('renders a run error above the footer', () => {
    render(<Harness runError="Could not start setup. Try again." />);

    expect(screen.getByTestId('run-error')).toHaveTextContent('Could not start setup. Try again.');
  });
});
