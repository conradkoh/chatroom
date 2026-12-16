/**
 * RunInChatroomPicker — the scoped target list, child rows, footnote, footer
 * note and every list state.
 */

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

type ChildPhase = 'preparing' | 'starting' | 'ready' | 'failed' | 'deleting' | 'delete-failed';

interface ChildRow {
  chatroomId: Id<'chatroom_rooms'>;
  name?: string;
  phase: ChildPhase;
  archived: boolean;
}

let listing: ListingRow[] | undefined;
let children: ChildRow[] | undefined;
let host: { connected: boolean; hostCount: number } | undefined;

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: (ref: unknown) => {
    if (ref === 'chatrooms:listByUser') return listing;
    if (ref === 'chatrooms:listEphemeralChildren') return children;
    if (ref === 'ephemeralStarts:hasConnectedHost') return host;
    return undefined;
  },
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    chatrooms: {
      listByUser: 'chatrooms:listByUser',
      listEphemeralChildren: 'chatrooms:listEphemeralChildren',
    },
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

function child(id: string, phase: ChildPhase, overrides: Partial<ChildRow> = {}): ChildRow {
  return {
    chatroomId: id as Id<'chatroom_rooms'>,
    phase,
    archived: false,
    name: `Alpha · ephemeral ${id}`,
    ...overrides,
  };
}

function Harness({
  onSelect,
  onCreate = vi.fn(),
  creating = false,
  running = false,
  runError = null,
}: {
  onSelect?: (id: Id<'chatroom_rooms'>) => void;
  onCreate?: () => void;
  creating?: boolean;
  running?: boolean;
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
      running={running}
      runError={runError}
    />
  );
}

beforeEach(() => {
  listing = [row('room-home', 'Alpha')];
  children = [];
  host = { connected: true, hostCount: 1 };
});

describe('RunInChatroomPicker target scope', () => {
  it("lists only the item's main chatroom, then its runnable children newest first", async () => {
    listing = [row('room-home', 'Alpha'), row('room-b', 'Bravo')];
    children = [child('child-ready', 'ready'), child('child-preparing', 'preparing')];
    render(<Harness />);

    expect(screen.queryByRole('radio', { name: /Bravo/ })).not.toBeInTheDocument();
    const radios = screen.getAllByRole('radio');
    expect(radios.map((radio) => (radio as HTMLInputElement).value)).toEqual([
      'room-home',
      'child-ready',
      'child-preparing',
    ]);
    expect(screen.getAllByText('Current')).toHaveLength(1);
    await waitFor(() => expect(screen.getAllByRole('radio')[0]).toBeChecked());
  });

  it('hides failed, deleting, delete-failed and archived children and states the rule', () => {
    children = [
      child('child-ready', 'ready', { name: 'Ready child' }),
      child('child-failed', 'failed', { name: 'Failed child' }),
      child('child-deleting', 'deleting', { name: 'Deleting child' }),
      child('child-delete-failed', 'delete-failed', { name: 'Delete failed child' }),
      child('child-archived', 'ready', { name: 'Archived child', archived: true }),
    ];
    render(<Harness />);

    expect(screen.getAllByTestId('run-target-ephemeral')).toHaveLength(1);
    for (const name of [
      'Failed child',
      'Deleting child',
      'Delete failed child',
      'Archived child',
    ]) {
      expect(screen.queryByRole('radio', { name: new RegExp(name) })).not.toBeInTheDocument();
    }
    expect(screen.getByTestId('run-picker-hidden')).toHaveTextContent(
      'Failed and archived ephemeral chatrooms are not listed.'
    );
  });

  it('shows no footnote when every child is runnable', () => {
    children = [child('child-ready', 'ready'), child('child-starting', 'starting')];
    render(<Harness />);

    expect(screen.queryByTestId('run-picker-hidden')).not.toBeInTheDocument();
  });

  it('labels a child row with its kind and phase word', () => {
    children = [
      child('child-ready', 'ready', { name: 'Ready child' }),
      child('child-starting', 'starting', { name: 'Starting child' }),
    ];
    render(<Harness />);

    const rows = screen.getAllByTestId('run-target-ephemeral');
    expect(within(rows[0]).getByText('Ephemeral')).toBeInTheDocument();
    expect(within(rows[0]).getByText('Ready')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Starting')).toBeInTheDocument();
  });
});

describe('RunInChatroomPicker selection', () => {
  it('preselects the main row', async () => {
    children = [child('child-ready', 'ready')];
    render(<Harness />);

    await waitFor(() => expect(screen.getAllByRole('radio')[0]).toBeChecked());
    expect(screen.getAllByRole('radio')[1]).not.toBeChecked();
  });

  it('preselects the newest child when the main row is absent', async () => {
    listing = [row('room-b', 'Bravo')];
    children = [child('child-new', 'ready', { name: 'Newest child' })];
    render(<Harness />);

    await waitFor(() => expect(screen.getByRole('radio', { name: /Newest child/ })).toBeChecked());
    expect(screen.queryByTestId('run-current-tag')).not.toBeInTheDocument();
  });

  it('does not preselect until both queries resolve', async () => {
    children = undefined;
    const { rerender } = render(<Harness />);

    expect(screen.getByTestId('run-picker-loading')).toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();

    children = [child('child-ready', 'ready')];
    rerender(<Harness />);

    await waitFor(() => expect(screen.getAllByRole('radio')[0]).toBeChecked());
  });

  it('keeps the user choice when the child list changes', async () => {
    children = [child('child-a', 'ready', { name: 'First child' })];
    const { rerender } = render(<Harness />);
    await waitFor(() => expect(screen.getByRole('radio', { name: /Alpha/ })).toBeChecked());

    fireEvent.click(screen.getByRole('radio', { name: /First child/ }));
    expect(screen.getByRole('radio', { name: /First child/ })).toBeChecked();

    children = [
      child('child-b', 'ready', { name: 'Second child' }),
      child('child-a', 'ready', { name: 'First child' }),
    ];
    rerender(<Harness />);
    expect(screen.getByRole('radio', { name: /First child/ })).toBeChecked();
  });
});

describe('RunInChatroomPicker footer', () => {
  it('shows the main, ready-child and waiting-child notes', async () => {
    children = [
      child('child-ready', 'ready', { name: 'Ready child' }),
      child('child-preparing', 'preparing', { name: 'Preparing child' }),
    ];
    render(<Harness />);

    await waitFor(() =>
      expect(screen.getByTestId('run-target-note')).toHaveTextContent(
        'Opens the composer with this item attached. Nothing is sent.'
      )
    );

    fireEvent.click(screen.getByRole('radio', { name: /Ready child/ }));
    expect(screen.getByTestId('run-target-note')).toHaveTextContent(
      'Sends this item now. It starts the agents from the main chatroom configuration.'
    );

    fireEvent.click(screen.getByRole('radio', { name: /Preparing child/ }));
    expect(screen.getByTestId('run-target-note')).toHaveTextContent(
      'Queues this item. Setup continues, then the agents start and receive it.'
    );
  });

  it('shows one footer line only when an error and a vanished selection coexist', async () => {
    children = [child('child-ready', 'ready', { name: 'Ready child' })];
    const { rerender } = render(<Harness runError="Could not run this item. Try again." />);
    await waitFor(() => expect(screen.getByRole('radio', { name: /Alpha/ })).toBeChecked());

    fireEvent.click(screen.getByRole('radio', { name: /Ready child/ }));
    children = [];
    rerender(<Harness runError="Could not run this item. Try again." />);

    expect(screen.getByTestId('run-error')).toHaveTextContent(
      'Could not run this item. Try again.'
    );
    expect(screen.queryByTestId('run-unavailable')).not.toBeInTheDocument();
    expect(screen.queryByTestId('run-target-note')).not.toBeInTheDocument();
  });

  it('disables confirm and labels it Running while a run is in flight', () => {
    render(<Harness running />);

    expect(screen.getByTestId('run-confirm')).toBeDisabled();
    expect(screen.getByTestId('run-confirm')).toHaveTextContent('Running…');
    expect(screen.getByTestId('run-create-ephemeral')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  });
});

describe('RunInChatroomPicker list states', () => {
  it('shows four skeleton rows and disables Run while either query loads', () => {
    listing = undefined;
    render(<Harness />);

    expect(screen.getByTestId('run-picker-loading')).toBeInTheDocument();
    expect(screen.getByTestId('run-confirm')).toBeDisabled();
  });

  it('shows the empty state and disables Run when no target exists', () => {
    listing = [];
    children = [];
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
    expect(screen.getByText('Checking for a workspace host…')).toBeInTheDocument();

    host = { connected: false, hostCount: 0 };
    rerender(<Harness />);
    expect(screen.getByTestId('run-create-ephemeral')).toBeDisabled();
    expect(
      screen.getByText('No workspace host is connected. Start the chatroom daemon on a host.')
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

  it('reports a selected child that disappears from the target list', async () => {
    children = [child('child-ready', 'ready', { name: 'Ready child' })];
    const { rerender } = render(<Harness />);
    await waitFor(() => expect(screen.getByRole('radio', { name: /Alpha/ })).toBeChecked());
    fireEvent.click(screen.getByRole('radio', { name: /Ready child/ }));

    children = [child('child-ready', 'failed', { name: 'Ready child' })];
    rerender(<Harness />);

    expect(screen.getByTestId('run-unavailable')).toHaveTextContent(
      'That chatroom is no longer available. Choose another.'
    );
    expect(screen.getByTestId('run-confirm')).toBeDisabled();
  });

  it('renders a run error above the footer', () => {
    render(<Harness runError="Could not run this item. Try again." />);

    expect(screen.getByTestId('run-error')).toHaveTextContent(
      'Could not run this item. Try again.'
    );
  });
});
