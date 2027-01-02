/**
 * RunInChatroomPicker — ephemeral-only target list, child rows, hidden note
 * and every loading, error, host and footer state.
 */

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import type { EphemeralChild } from '@workspace/backend/src/domain/usecase/chatroom/ephemeral-child';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PickerFallback, RunInChatroomPicker } from './RunInChatroomPicker';

let children: EphemeralChild[] | undefined;
let childrenThrows = false;
let host: { connected: boolean; hostCount: number } | undefined;

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: (ref: unknown) => {
    if (ref === 'chatrooms:listEphemeralChildren') {
      if (childrenThrows) throw new Error('list failed');
      return children;
    }
    if (ref === 'ephemeralStarts:hasConnectedHost') return host;
    return undefined;
  },
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    chatrooms: {
      listEphemeralChildren: 'chatrooms:listEphemeralChildren',
    },
    ephemeralStarts: { hasConnectedHost: 'ephemeralStarts:hasConnectedHost' },
  },
}));

const HOME = 'room-home' as Id<'chatroom_rooms'>;

function child(
  id: string,
  phase: EphemeralChild['phase'],
  overrides: Partial<EphemeralChild> = {}
): EphemeralChild {
  const completed = overrides.completed ?? false;
  return {
    chatroomId: id as Id<'chatroom_rooms'>,
    type: 'ephemeral',
    name: `Alpha · ephemeral ${id}`,
    phase,
    completed,
    archived: completed,
    hasUnread: false,
    sensitive: false,
    effectiveSensitive: false,
    missingParent: false,
    createdAt: 1,
    ...overrides,
  };
}

interface PickerHarnessProps {
  onSelect?: (id: Id<'chatroom_rooms'>) => void;
  onRun?: () => void;
  onCreate?: () => void;
  onCancel?: () => void;
  creating?: boolean;
  running?: boolean;
  runError?: string | null;
  initialSelectedId?: Id<'chatroom_rooms'> | null;
}

function PickerHarness({
  onSelect,
  onRun = vi.fn(),
  onCreate = vi.fn(),
  onCancel = vi.fn(),
  creating = false,
  running = false,
  runError = null,
  initialSelectedId = null,
}: PickerHarnessProps) {
  const [selectedId, setSelectedId] = useState<Id<'chatroom_rooms'> | null>(initialSelectedId);
  return (
    <RunInChatroomPicker
      chatroomId={HOME}
      selectedId={selectedId}
      onSelect={(id) => {
        setSelectedId(id);
        onSelect?.(id);
      }}
      onCancel={onCancel}
      onRun={onRun}
      onCreate={onCreate}
      creating={creating}
      running={running}
      runError={runError}
    />
  );
}

function renderPicker(props: PickerHarnessProps = {}) {
  return render(<PickerHarness {...props} />);
}

beforeEach(() => {
  children = [];
  childrenThrows = false;
  host = { connected: true, hostCount: 1 };
});

describe('RunInChatroomPicker target markup', () => {
  it('matches the target markup for a loaded picker with one ready child', async () => {
    children = [child('child-ready', 'ready', { name: 'Ready child' })];
    const { container } = renderPicker();

    await waitFor(() => expect(screen.getByRole('radiogroup')).toBeInTheDocument());

    expect(container).toMatchInlineSnapshot(`
      <div>
        <div
          class="flex min-h-0 flex-1 flex-col focus:outline-none"
          data-slot="run-picker-body"
          tabindex="-1"
        >
          <div
            class="shrink-0 px-4 pt-4 pb-3"
          >
            <h3
              class="text-sm font-bold uppercase tracking-wider text-chatroom-text-primary"
            >
              Run in Chatroom
            </h3>
            <p
              class="mt-1 text-xs text-chatroom-text-muted"
            >
              Run this item in a new ephemeral chatroom or an existing one.
            </p>
          </div>
          <div
            class="shrink-0 px-4 pb-4"
          >
            <button
              class="flex min-h-16 w-full items-center gap-3 border-2 border-transparent bg-chatroom-accent px-4 py-3 text-left text-chatroom-text-on-accent transition-all duration-100 hover:bg-chatroom-accent/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-chatroom-accent focus-visible:ring-offset-2 focus-visible:ring-offset-chatroom-bg-primary disabled:cursor-not-allowed disabled:border-chatroom-border disabled:bg-chatroom-bg-tertiary disabled:text-chatroom-text-muted disabled:hover:bg-chatroom-bg-tertiary"
              data-testid="run-create-ephemeral"
              type="button"
            >
              <svg
                aria-hidden="true"
                class="lucide lucide-message-square-plus shrink-0"
                fill="none"
                height="16"
                stroke="currentColor"
                stroke-linecap="round"
                stroke-linejoin="round"
                stroke-width="2"
                viewBox="0 0 24 24"
                width="16"
                xmlns="http://www.w3.org/2000/svg"
              >
                <path
                  d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"
                />
                <path
                  d="M12 7v6"
                />
                <path
                  d="M9 10h6"
                />
              </svg>
              <span
                class="min-w-0 flex-1"
              >
                <span
                  class="block text-xs font-bold uppercase tracking-wide"
                >
                  Run in a new ephemeral chatroom
                </span>
                <span
                  class="mt-0.5 block text-[10px] font-medium leading-snug"
                  data-testid="run-create-reason"
                >
                  Starts a new ephemeral chatroom and runs this item there.
                </span>
              </span>
              <svg
                aria-hidden="true"
                class="lucide lucide-arrow-right shrink-0"
                fill="none"
                height="16"
                stroke="currentColor"
                stroke-linecap="round"
                stroke-linejoin="round"
                stroke-width="2"
                viewBox="0 0 24 24"
                width="16"
                xmlns="http://www.w3.org/2000/svg"
              >
                <path
                  d="M5 12h14"
                />
                <path
                  d="m12 5 7 7-7 7"
                />
              </svg>
            </button>
          </div>
          <div
            class="flex min-h-0 flex-1 flex-col border-t-2 border-chatroom-border-strong"
          >
            <div
              class="flex shrink-0 items-center justify-between px-4 pt-3 pb-2"
            >
              <h4
                class="text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted"
                id="run-existing-heading"
              >
                Existing ephemeral chatrooms
              </h4>
              <span
                class="font-mono text-[10px] font-bold tabular-nums text-chatroom-text-muted"
              >
                1
              </span>
            </div>
            <div
              aria-labelledby="run-existing-heading"
              class="min-h-0 flex-1 overflow-y-auto"
              role="radiogroup"
            >
              <label
                class="flex min-h-12 cursor-pointer items-center gap-3 border-b border-l-2 border-chatroom-border border-l-transparent px-4 py-2.5 transition-colors hover:bg-chatroom-bg-hover has-[:checked]:border-l-chatroom-accent has-[:checked]:bg-chatroom-bg-hover has-[:focus-visible]:border-l-chatroom-accent has-[:focus-visible]:bg-chatroom-bg-hover has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50 has-[:disabled]:hover:bg-transparent"
                data-phase="ready"
                data-testid="run-target-ephemeral"
              >
                <input
                  class="peer sr-only"
                  name="run-in-chatroom-target"
                  type="radio"
                  value="child-ready"
                />
                <span
                  aria-hidden="true"
                  class="flex h-4 w-4 shrink-0 items-center justify-center border-2 border-chatroom-border-strong text-chatroom-text-on-accent peer-checked:border-chatroom-accent peer-checked:bg-chatroom-accent peer-focus-visible:border-chatroom-accent"
                />
                <span
                  class="min-w-0 flex-1 truncate text-xs font-bold uppercase tracking-wide text-chatroom-text-primary"
                  data-testid="run-target-name"
                >
                  Ready child
                </span>
                <span
                  class="shrink-0 text-[10px] font-bold uppercase tracking-wide text-chatroom-status-success"
                  data-testid="run-target-phase"
                >
                  Ready
                </span>
              </label>
            </div>
          </div>
        </div>
        <div
          class="flex min-h-[84px] flex-shrink-0 flex-wrap items-center gap-2 border-t-2 border-chatroom-border-strong p-4"
          data-testid="run-picker-footer"
        >
          <p
            class="w-full text-[10px] leading-snug text-chatroom-text-muted"
            data-testid="run-target-note"
            id="run-selected-note"
          >
            Select an existing chatroom to run this item there.
          </p>
          <button
            class="flex items-center gap-1 px-3 py-1.5 text-[11px] font-bold uppercase tracking-wide border-2 border-chatroom-border text-chatroom-text-secondary hover:bg-chatroom-bg-hover hover:border-chatroom-border-strong hover:text-chatroom-text-primary transition-all duration-100 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:border-chatroom-accent focus-visible:bg-chatroom-bg-hover focus-visible:outline-none"
            type="button"
          >
            Cancel
          </button>
          <button
            aria-describedby="run-selected-note"
            class="ml-auto flex items-center gap-1 border-2 border-chatroom-accent px-3 py-1.5 text-[11px] font-bold uppercase tracking-wide text-chatroom-text-primary transition-all duration-100 hover:bg-chatroom-bg-hover focus-visible:border-chatroom-accent focus-visible:bg-chatroom-bg-hover focus-visible:outline-none disabled:cursor-not-allowed disabled:border-chatroom-border disabled:text-chatroom-text-muted disabled:hover:bg-transparent"
            data-testid="run-confirm"
            disabled=""
            type="button"
          >
            <svg
              aria-hidden="true"
              class="lucide lucide-play"
              fill="none"
              height="12"
              stroke="currentColor"
              stroke-linecap="round"
              stroke-linejoin="round"
              stroke-width="2"
              viewBox="0 0 24 24"
              width="12"
              xmlns="http://www.w3.org/2000/svg"
            >
              <polygon
                points="6 3 20 12 6 21 6 3"
              />
            </svg>
            Run in the selected chatroom
          </button>
        </div>
      </div>
    `);
  });
});

describe('RunInChatroomPicker target scope', () => {
  it('lists runnable children in query order and names an unnamed child', async () => {
    children = [
      child('child-preparing', 'preparing', { name: 'Preparing child' }),
      child('child-unnamed', 'ready', { name: undefined }),
      child('child-ready', 'ready', { name: 'Ready child' }),
      child('child-failed', 'failed', { name: 'Failed child' }),
    ];
    renderPicker();

    await waitFor(() => expect(screen.getAllByTestId('run-target-name')).toHaveLength(3));
    expect(screen.getAllByTestId('run-target-name').map((node) => node.textContent)).toEqual([
      'Preparing child',
      'Ephemeral chatroom',
      'Ready child',
    ]);
  });

  it('lists no main chatroom, tags nothing Current and preselects no child', async () => {
    children = [
      child('child-ready', 'ready', { name: 'Ready child' }),
      child('child-preparing', 'preparing', { name: 'Preparing child' }),
    ];
    renderPicker();

    await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(2));
    expect(
      screen.queryByRole('radio', { name: /Alpha · ephemeral room-home/ })
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId('run-current-tag')).not.toBeInTheDocument();
    for (const radio of screen.getAllByRole('radio')) {
      expect(radio).not.toBeChecked();
    }
    expect(screen.getByTestId('run-confirm')).toBeDisabled();
    expect(screen.getByTestId('run-target-note')).toHaveTextContent(
      'Select an existing chatroom to run this item there.'
    );
  });

  it('labels each child row with its name and phase word', async () => {
    children = [
      child('child-ready', 'ready', { name: 'Ready child' }),
      child('child-preparing', 'preparing', { name: 'Preparing child' }),
      child('child-starting', 'starting', { name: 'Starting child' }),
    ];
    renderPicker();

    await waitFor(() => expect(screen.getAllByTestId('run-target-ephemeral')).toHaveLength(3));
    const rows = screen.getAllByTestId('run-target-ephemeral');
    expect(within(rows[0]).getByText('Ready child')).toBeInTheDocument();
    expect(within(rows[0]).getByTestId('run-target-phase')).toHaveTextContent('Ready');
    expect(within(rows[0]).getByTestId('run-target-phase')).toHaveClass(
      'text-chatroom-status-success'
    );
    expect(within(rows[1]).getByTestId('run-target-phase')).toHaveTextContent('Preparing');
    expect(within(rows[1]).getByTestId('run-target-phase')).toHaveClass(
      'text-chatroom-status-info'
    );
    expect(within(rows[2]).getByTestId('run-target-phase')).toHaveTextContent('Starting');
    expect(within(rows[2]).getByTestId('run-target-phase')).toHaveClass(
      'text-chatroom-status-info'
    );
    expect(screen.getByRole('radio', { name: /Ready child.*Ready/ })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Preparing child.*Preparing/ })).toBeInTheDocument();
  });

  it('hides failed, deleting, delete-failed and completed children and states the rule', async () => {
    children = [
      child('child-ready', 'ready', { name: 'Ready child' }),
      child('child-failed', 'failed', { name: 'Failed child' }),
      child('child-deleting', 'deleting', { name: 'Deleting child' }),
      child('child-delete-failed', 'delete-failed', { name: 'Delete failed child' }),
      child('child-completed', 'ready', { name: 'Completed child', completed: true }),
    ];
    renderPicker();

    await waitFor(() => expect(screen.getAllByTestId('run-target-ephemeral')).toHaveLength(1));
    for (const name of [
      'Failed child',
      'Deleting child',
      'Delete failed child',
      'Completed child',
    ]) {
      expect(screen.queryByRole('radio', { name: new RegExp(name) })).not.toBeInTheDocument();
    }
    expect(screen.getByTestId('run-picker-hidden')).toHaveTextContent(
      'Failed, deleting, and completed ephemeral chatrooms are not listed.'
    );
  });

  it('shows no hidden note when every child is runnable', async () => {
    children = [child('child-ready', 'ready'), child('child-starting', 'starting')];
    renderPicker();

    await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(2));
    expect(screen.queryByTestId('run-picker-hidden')).not.toBeInTheDocument();
  });

  it('shows the runnable child count beside the existing heading and hides it at zero', async () => {
    children = [
      child('child-ready', 'ready', { name: 'Ready child' }),
      child('child-starting', 'starting'),
    ];
    const view = renderPicker();

    await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(2));
    const heading = screen.getByRole('heading', { name: 'Existing ephemeral chatrooms' });
    expect(within(heading.parentElement!).getByText('2')).toBeInTheDocument();

    children = [];
    view.rerender(<PickerHarness />);
    await waitFor(() => expect(screen.getByTestId('run-picker-empty')).toBeInTheDocument());
    expect(
      screen
        .getByRole('heading', { name: 'Existing ephemeral chatrooms' })
        .parentElement?.querySelector('span')
    ).toBeNull();
  });
});

describe('RunInChatroomPicker selection and footer', () => {
  it('selects a ready child and shows the immediate note and run action', async () => {
    children = [child('child-ready', 'ready', { name: 'Ready child' })];
    const onRun = vi.fn();
    const onSelect = vi.fn();
    renderPicker({ onRun, onSelect });

    await waitFor(() =>
      expect(screen.getByRole('radio', { name: /Ready child.*Ready/ })).toBeInTheDocument()
    );
    await waitFor(() =>
      expect(screen.getByTestId('run-target-note')).toHaveTextContent(
        'Select an existing chatroom to run this item there.'
      )
    );
    expect(screen.getByTestId('run-confirm')).toBeDisabled();

    fireEvent.click(screen.getByRole('radio', { name: /Ready child.*Ready/ }));

    expect(onSelect).toHaveBeenCalledWith('child-ready');
    expect(screen.getByRole('radio', { name: /Ready child.*Ready/ })).toBeChecked();
    expect(screen.getByTestId('run-confirm')).toBeEnabled();
    expect(screen.getByTestId('run-confirm')).toHaveTextContent('Run in the selected chatroom');
    expect(screen.getByTestId('run-confirm').querySelector('svg.lucide-play')).not.toBeNull();
    expect(screen.getByTestId('run-target-note')).toHaveTextContent(
      'Sends this item to the selected chatroom immediately.'
    );

    fireEvent.click(screen.getByTestId('run-confirm'));
    expect(onRun).toHaveBeenCalledTimes(1);
  });

  it('shows the queue note for a preparing or starting child', async () => {
    children = [
      child('child-preparing', 'preparing', { name: 'Preparing child' }),
      child('child-starting', 'starting', { name: 'Starting child' }),
    ];
    renderPicker();

    await waitFor(() =>
      expect(screen.getByRole('radio', { name: /Preparing child.*Preparing/ })).toBeInTheDocument()
    );
    fireEvent.click(screen.getByRole('radio', { name: /Preparing child.*Preparing/ }));
    expect(screen.getByTestId('run-target-note')).toHaveTextContent(
      'Queues this item. It sends automatically when setup finishes.'
    );

    fireEvent.click(screen.getByRole('radio', { name: /Starting child.*Starting/ }));
    expect(screen.getByTestId('run-target-note')).toHaveTextContent(
      'Queues this item. It sends automatically when setup finishes.'
    );
  });

  it('starts a new chatroom from the primary action even while a child is selected', async () => {
    children = [child('child-ready', 'ready', { name: 'Ready child' })];
    const onCreate = vi.fn();
    const onRun = vi.fn();
    renderPicker({ onCreate, onRun });

    await waitFor(() =>
      expect(screen.getByRole('radio', { name: /Ready child.*Ready/ })).toBeInTheDocument()
    );
    fireEvent.click(screen.getByRole('radio', { name: /Ready child.*Ready/ }));
    fireEvent.click(screen.getByTestId('run-create-ephemeral'));

    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onRun).not.toHaveBeenCalled();
  });

  it('reports a selected child that disappears from the runnable list', async () => {
    children = [child('child-ready', 'ready', { name: 'Ready child' })];
    const view = renderPicker();

    await waitFor(() =>
      expect(screen.getByRole('radio', { name: /Ready child.*Ready/ })).toBeInTheDocument()
    );
    fireEvent.click(screen.getByRole('radio', { name: /Ready child.*Ready/ }));
    expect(screen.getByTestId('run-confirm')).toBeEnabled();

    children = [child('child-ready', 'failed', { name: 'Ready child' })];
    view.rerender(<PickerHarness />);

    await waitFor(() =>
      expect(screen.getByTestId('run-unavailable')).toHaveTextContent(
        'That chatroom is no longer available. Choose another.'
      )
    );
    expect(screen.getByTestId('run-unavailable')).toHaveAttribute('role', 'alert');
    expect(screen.getByTestId('run-confirm')).toBeDisabled();
    expect(screen.queryByTestId('run-target-note')).not.toBeInTheDocument();
  });

  it('renders one footer line with runError winning over unavailable and note', async () => {
    children = [child('child-ready', 'ready', { name: 'Ready child' })];
    const view = renderPicker({ runError: 'Could not run this item. Try again.' });

    await waitFor(() =>
      expect(screen.getByRole('radio', { name: /Ready child.*Ready/ })).toBeInTheDocument()
    );
    fireEvent.click(screen.getByRole('radio', { name: /Ready child.*Ready/ }));
    expect(screen.getByTestId('run-error')).toHaveTextContent(
      'Could not run this item. Try again.'
    );
    expect(screen.getByTestId('run-error')).toHaveAttribute('role', 'alert');
    expect(screen.queryByTestId('run-unavailable')).not.toBeInTheDocument();
    expect(screen.queryByTestId('run-target-note')).not.toBeInTheDocument();

    children = [];
    view.rerender(<PickerHarness runError="Could not run this item. Try again." />);

    expect(screen.getByTestId('run-error')).toBeInTheDocument();
    expect(screen.queryByTestId('run-unavailable')).not.toBeInTheDocument();
    expect(screen.queryByTestId('run-target-note')).not.toBeInTheDocument();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  it('disables confirm and labels it Running while a run is in flight', async () => {
    children = [child('child-ready', 'ready', { name: 'Ready child' })];
    renderPicker({ running: true, initialSelectedId: 'child-ready' as Id<'chatroom_rooms'> });

    await waitFor(() => expect(screen.getByRole('radio')).toBeInTheDocument());
    expect(screen.getByTestId('run-confirm')).toBeDisabled();
    expect(screen.getByTestId('run-confirm')).toHaveTextContent('Running…');
    expect(
      screen
        .getByTestId('run-confirm')
        .querySelector('svg.lucide-loader-circle, svg.lucide-loader-2')
    ).not.toBeNull();
    expect(screen.getByTestId('run-create-ephemeral')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(screen.getByRole('radio')).toBeDisabled();
  });

  it('disables every control and labels the primary Starting setup while creating', async () => {
    children = [child('child-ready', 'ready', { name: 'Ready child' })];
    renderPicker({ creating: true, initialSelectedId: 'child-ready' as Id<'chatroom_rooms'> });

    await waitFor(() => expect(screen.getByRole('radio')).toBeInTheDocument());
    expect(screen.getByTestId('run-create-ephemeral')).toBeDisabled();
    expect(screen.getByTestId('run-create-ephemeral')).toHaveTextContent('Starting setup…');
    expect(screen.getByTestId('run-confirm')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(screen.getByRole('radio')).toBeDisabled();
  });

  it('ignores clicks on the primary action while a create is in flight', () => {
    const onCreate = vi.fn();
    renderPicker({ creating: true, onCreate });

    fireEvent.click(screen.getByTestId('run-create-ephemeral'));

    expect(onCreate).not.toHaveBeenCalled();
  });
});

describe('RunInChatroomPicker loading and list states', () => {
  it('shows four skeleton rows while children load without empty or no-host copy', () => {
    children = undefined;
    const onCreate = vi.fn();
    renderPicker({ onCreate });

    const loading = screen.getByTestId('run-picker-loading');
    expect(loading).toHaveAttribute('role', 'status');
    expect(loading).toHaveAttribute('aria-label', 'Loading existing ephemeral chatrooms');
    expect(loading).toHaveAttribute('aria-busy', 'true');
    expect(loading.querySelector('[aria-hidden="true"]')?.children).toHaveLength(4);
    expect(screen.queryByTestId('run-picker-empty')).not.toBeInTheDocument();
    expect(screen.queryByText('No existing ephemeral chatrooms')).not.toBeInTheDocument();
    expect(screen.queryByText(/No workspace host is connected/)).not.toBeInTheDocument();
    expect(screen.queryByTestId('run-target-note')).not.toBeInTheDocument();
    expect(screen.getByTestId('run-confirm')).toBeDisabled();
    expect(screen.getByTestId('run-create-ephemeral')).toBeEnabled();

    fireEvent.click(screen.getByTestId('run-create-ephemeral'));
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it('shows the empty state and keeps the primary action clickable', async () => {
    children = [];
    const onCreate = vi.fn();
    renderPicker({ onCreate });

    await waitFor(() =>
      expect(screen.getByTestId('run-picker-empty')).toHaveTextContent(
        'No existing ephemeral chatrooms'
      )
    );
    expect(screen.getByTestId('run-picker-empty')).toHaveTextContent(
      'Start a new ephemeral chatroom to run this item.'
    );
    expect(screen.getByTestId('run-confirm')).toBeDisabled();
    expect(screen.getByTestId('run-create-ephemeral')).toBeEnabled();

    fireEvent.click(screen.getByTestId('run-create-ephemeral'));
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it('shows the child-list error with retry and keeps the primary action usable', async () => {
    childrenThrows = true;
    children = [child('child-ready', 'ready', { name: 'Ready child' })];
    const onCreate = vi.fn();
    const view = renderPicker({ onCreate });

    const error = screen.getByTestId('run-picker-error');
    expect(error).toHaveTextContent('Could not load existing ephemeral chatrooms');
    expect(error).toHaveTextContent('Check your connection and try again.');
    expect(screen.queryByTestId('run-target-note')).not.toBeInTheDocument();
    expect(screen.getByTestId('run-confirm')).toBeDisabled();
    expect(screen.getByTestId('run-create-ephemeral')).toBeEnabled();

    fireEvent.click(screen.getByTestId('run-create-ephemeral'));
    expect(onCreate).toHaveBeenCalledTimes(1);

    childrenThrows = false;
    children = undefined;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(screen.queryByTestId('run-picker-error')).not.toBeInTheDocument();
    expect(screen.getByTestId('run-picker-loading')).toBeInTheDocument();

    children = [child('child-ready', 'ready', { name: 'Ready child' })];
    view.rerender(<PickerHarness />);

    await waitFor(() =>
      expect(screen.getByRole('radio', { name: /Ready child.*Ready/ })).toBeInTheDocument()
    );
    expect(screen.queryByTestId('run-picker-error')).not.toBeInTheDocument();
    expect(screen.queryByTestId('run-picker-loading')).not.toBeInTheDocument();
  });

  it('checks host presence before enabling the primary action', () => {
    host = undefined;
    const view = renderPicker();
    expect(screen.getByTestId('run-create-ephemeral')).toBeDisabled();
    expect(screen.getByTestId('run-create-reason')).toHaveTextContent(
      'Checking for a workspace host…'
    );
    expect(screen.queryByText(/No workspace host is connected/)).not.toBeInTheDocument();

    host = { connected: false, hostCount: 0 };
    view.rerender(<PickerHarness />);
    expect(screen.getByTestId('run-create-ephemeral')).toBeDisabled();
    expect(screen.getByTestId('run-create-reason')).toHaveTextContent(
      'No workspace host is connected. Start the chatroom daemon on a host.'
    );

    host = { connected: true, hostCount: 1 };
    view.rerender(<PickerHarness />);
    expect(screen.getByTestId('run-create-ephemeral')).toBeEnabled();
    expect(screen.getByTestId('run-create-reason')).toHaveTextContent(
      'Starts a new ephemeral chatroom and runs this item there.'
    );
  });

  it('focuses the primary action when the picker opens with a connected host', async () => {
    renderPicker();

    await waitFor(() => expect(screen.getByTestId('run-create-ephemeral')).toHaveFocus());
  });

  it('keeps focus in the picker body while the host is unresolved or disconnected', async () => {
    host = undefined;
    const view = renderPicker();
    const body = view.container.querySelector('[data-slot="run-picker-body"]');

    await waitFor(() => expect(body).toHaveFocus());
    expect(screen.getByTestId('run-create-ephemeral')).toBeDisabled();

    host = { connected: false, hostCount: 0 };
    view.rerender(<PickerHarness />);

    await waitFor(() => expect(body).toHaveFocus());
    expect(screen.getByTestId('run-create-ephemeral')).toBeDisabled();
  });

  it('moves focus to the primary action when the host resolves to connected', async () => {
    host = undefined;
    const view = renderPicker();
    const body = view.container.querySelector('[data-slot="run-picker-body"]');
    await waitFor(() => expect(body).toHaveFocus());

    host = { connected: true, hostCount: 1 };
    view.rerender(<PickerHarness />);

    await waitFor(() => expect(screen.getByTestId('run-create-ephemeral')).toHaveFocus());
  });

  it('keeps the primary action at least 64 px high and the footer at least 84 px high', () => {
    renderPicker();

    expect(screen.getByTestId('run-create-ephemeral')).toHaveClass('min-h-16');
    expect(screen.getByTestId('run-picker-footer')).toHaveClass('min-h-[84px]');
  });

  it('keeps an existing child run enabled when no workspace host is connected', async () => {
    host = { connected: false, hostCount: 0 };
    children = [child('child-ready', 'ready', { name: 'Ready child' })];
    renderPicker();

    await waitFor(() =>
      expect(screen.getByRole('radio', { name: /Ready child.*Ready/ })).toBeInTheDocument()
    );
    expect(screen.getByTestId('run-create-ephemeral')).toBeDisabled();

    fireEvent.click(screen.getByRole('radio', { name: /Ready child.*Ready/ }));
    expect(screen.getByTestId('run-confirm')).toBeEnabled();
  });

  it('shows the whole-picker fallback with retry and cancel', () => {
    const onRetry = vi.fn();
    const onCancel = vi.fn();
    render(<PickerFallback onRetry={onRetry} onCancel={onCancel} />);

    expect(screen.getByTestId('run-picker-fallback-error')).toHaveTextContent(
      'Could not load the Run in Chatroom options'
    );
    expect(screen.getByTestId('run-picker-fallback-error')).toHaveTextContent(
      'Check your connection and try again.'
    );
    expect(screen.queryByTestId('run-confirm')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
