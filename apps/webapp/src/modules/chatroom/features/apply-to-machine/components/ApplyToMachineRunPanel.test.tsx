import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type * as ConvexReact from 'convex/react';
import { useRef } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApplyToMachineRunPanel } from './ApplyToMachineRunPanel';
import type {
  ApplyToMachineCancelResult,
  ApplyToMachineDismissResult,
  ApplyToMachineRun,
  ApplyToMachineTargetJob,
} from '../types/applyToMachine';

type PageStatus = 'LoadingFirstPage' | 'LoadingMore' | 'CanLoadMore' | 'Exhausted';

const mocks = vi.hoisted(() => ({
  paginated: {
    results: [] as unknown[],
    status: 'Exhausted' as PageStatus,
    loadMore: vi.fn(),
  },
  paginatedCalls: [] as { query: unknown; args: unknown; opts: unknown }[],
}));

vi.mock('convex/react', async (importOriginal) => {
  const actual = await importOriginal<typeof ConvexReact>();
  return {
    ...actual,
    usePaginatedQuery: (query: unknown, args: unknown, opts: unknown) => {
      mocks.paginatedCalls.push({ query, args, opts });
      return mocks.paginated;
    },
  };
});

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionId: () => ['session-1'],
}));

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    applyToMachine: {
      listTargets: 'applyToMachine:listTargets',
    },
  },
}));

const ZERO_COUNTS: ApplyToMachineRun['counts'] = {
  total: 0,
  pending: 0,
  changed: 0,
  unchanged: 0,
  skipped: 0,
  failed: 0,
};

function run(overrides: Partial<ApplyToMachineRun> = {}): ApplyToMachineRun {
  return {
    runId: 'run-1' as never,
    status: 'running',
    source: {
      teamStructureId: 'duo@1',
      teamName: 'Duo',
      workspaceLabel: 'host-a:/repo',
      hasSavedSettings: true,
    },
    counts: { ...ZERO_COUNTS },
    canCancel: true,
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  };
}

function job(overrides: Partial<ApplyToMachineTargetJob> = {}): ApplyToMachineTargetJob {
  return {
    chatroomId: 'room-alpha' as never,
    displayName: 'Alpha',
    status: 'done',
    outcome: 'team_switched',
    ...overrides,
  };
}

interface PanelOverrides {
  cancelRun?: () => Promise<ApplyToMachineCancelResult>;
  dismissRun?: () => Promise<ApplyToMachineDismissResult>;
}

function Harness(props: {
  run: ApplyToMachineRun;
  cancelRun: () => Promise<ApplyToMachineCancelResult>;
  dismissRun: () => Promise<ApplyToMachineDismissResult>;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={triggerRef} type="button">
        Apply to machine
      </button>
      <ApplyToMachineRunPanel
        run={props.run}
        cancelRun={props.cancelRun}
        dismissRun={props.dismissRun}
        returnFocusRef={triggerRef}
      />
    </>
  );
}

function renderPanel(runArg: ApplyToMachineRun, overrides: PanelOverrides = {}) {
  const cancelRun =
    overrides.cancelRun ??
    vi.fn(async (): Promise<ApplyToMachineCancelResult> => ({ outcome: 'cancelled' }));
  const dismissRun =
    overrides.dismissRun ??
    vi.fn(async (): Promise<ApplyToMachineDismissResult> => ({ outcome: 'dismissed' }));
  const view = render(<Harness run={runArg} cancelRun={cancelRun} dismissRun={dismissRun} />);
  return {
    ...view,
    cancelRun,
    dismissRun,
    rerenderRun: (next: ApplyToMachineRun) =>
      view.rerender(<Harness run={next} cancelRun={cancelRun} dismissRun={dismissRun} />),
  };
}

const root = () => screen.getByTestId('apply-to-machine-run');
const trigger = () => screen.getByRole('button', { name: 'Apply to machine' });

describe('ApplyToMachineRunPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.paginated = { results: [], status: 'Exhausted', loadMore: vi.fn() };
    mocks.paginatedCalls.length = 0;
  });

  describe('active panel', () => {
    it('shows the discovering phase and an empty progress bar at zero', () => {
      renderPanel(run({ status: 'discovering' }));

      const progress = screen.getByTestId('apply-to-machine-progress');
      expect(progress).toHaveAttribute('role', 'status');
      expect(progress).toHaveTextContent('Finding chatrooms on this machine…');
      const bar = screen.getByRole('progressbar');
      expect(bar).toHaveAttribute('aria-label', 'Apply progress');
      expect(bar).toHaveAttribute('aria-valuenow', '0');
      expect(bar).toHaveAttribute('aria-valuemax', '1');
      expect(root()).toHaveAttribute('data-status', 'discovering');
    });

    it('appends the discovered count while discovering', () => {
      renderPanel(
        run({ status: 'discovering', counts: { ...ZERO_COUNTS, total: 50, pending: 50 } })
      );

      expect(screen.getByTestId('apply-to-machine-progress')).toHaveTextContent(
        'Finding chatrooms on this machine… 50 found'
      );
      expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuemax', '50');
    });

    it('shows done over total and sets the progress value while running', () => {
      renderPanel(
        run({ status: 'running', counts: { ...ZERO_COUNTS, total: 12, pending: 9, changed: 3 } })
      );

      expect(screen.getByTestId('apply-to-machine-progress')).toHaveTextContent(
        'Applying to chatrooms… 3 of 12 done'
      );
      const bar = screen.getByRole('progressbar');
      expect(bar).toHaveAttribute('aria-valuenow', '3');
      expect(bar).toHaveAttribute('aria-valuemax', '12');
    });

    it('renders no target list, no dismiss button, and does not subscribe listTargets while active', () => {
      renderPanel(run({ status: 'running' }));

      expect(screen.queryByTestId('apply-to-machine-run-targets')).toBeNull();
      expect(screen.queryByTestId('apply-to-machine-summary-dismiss')).toBeNull();
      expect(mocks.paginatedCalls).toHaveLength(0);
      expect(screen.getByTestId('apply-to-machine-cancel-run')).toHaveTextContent('Cancel apply');
    });

    it('opens the stop confirm on Cancel apply with Keep applying focused and no cancel call', async () => {
      const { cancelRun } = renderPanel(run({ status: 'running' }));

      await userEvent.click(screen.getByTestId('apply-to-machine-cancel-run'));

      const confirm = screen.getByTestId('apply-to-machine-stop-confirm');
      expect(confirm).toHaveAttribute('role', 'alertdialog');
      expect(screen.getByText('Stop applying?')).toBeInTheDocument();
      expect(screen.getByTestId('apply-to-machine-stop-body')).toHaveTextContent(
        'No chatroom has changed yet. Stopping prevents more chatrooms from being updated.'
      );
      await waitFor(() => expect(screen.getByTestId('apply-to-machine-stop-keep')).toHaveFocus());
      expect(cancelRun).not.toHaveBeenCalled();

      await userEvent.click(screen.getByTestId('apply-to-machine-stop-keep'));

      expect(screen.queryByTestId('apply-to-machine-stop-confirm')).toBeNull();
      await waitFor(() => expect(screen.getByTestId('apply-to-machine-cancel-run')).toHaveFocus());
    });

    it('closes the stop confirm on Escape and returns focus to Cancel apply', async () => {
      renderPanel(run({ status: 'running' }));
      await userEvent.click(screen.getByTestId('apply-to-machine-cancel-run'));
      await waitFor(() => expect(screen.getByTestId('apply-to-machine-stop-keep')).toHaveFocus());

      await userEvent.keyboard('{Escape}');

      expect(screen.queryByTestId('apply-to-machine-stop-confirm')).toBeNull();
      await waitFor(() => expect(screen.getByTestId('apply-to-machine-cancel-run')).toHaveFocus());
    });

    it('shows Cancelling… and disables both confirm buttons while the stop is pending', async () => {
      let resolve!: (value: ApplyToMachineCancelResult) => void;
      const cancelRun = vi.fn(
        () =>
          new Promise<ApplyToMachineCancelResult>((done) => {
            resolve = done;
          })
      );
      renderPanel(run({ status: 'running' }), { cancelRun });

      await userEvent.click(screen.getByTestId('apply-to-machine-cancel-run'));
      await userEvent.click(screen.getByTestId('apply-to-machine-stop-confirm-button'));

      expect(cancelRun).toHaveBeenCalledTimes(1);
      const stop = screen.getByTestId('apply-to-machine-stop-confirm-button');
      expect(stop).toHaveTextContent('Cancelling…');
      expect(stop).toBeDisabled();
      expect(stop).toHaveAttribute('aria-busy', 'true');
      expect(stop.querySelector('svg')).toHaveClass('animate-spin');
      expect(screen.getByTestId('apply-to-machine-stop-keep')).toBeDisabled();

      await userEvent.click(stop);
      expect(cancelRun).toHaveBeenCalledTimes(1);

      await act(async () => {
        resolve({ outcome: 'cancelled' });
      });
    });

    it('renders a cancel error as an alert and re-enables Stop apply for retry', async () => {
      const cancelRun = vi
        .fn<() => Promise<ApplyToMachineCancelResult>>()
        .mockRejectedValueOnce(new Error('transport'))
        .mockResolvedValueOnce({ outcome: 'cancelled' });
      renderPanel(run({ status: 'running' }), { cancelRun });

      await userEvent.click(screen.getByTestId('apply-to-machine-cancel-run'));
      await userEvent.click(screen.getByTestId('apply-to-machine-stop-confirm-button'));

      const alert = await screen.findByTestId('apply-to-machine-cancel-error');
      expect(alert).toHaveAttribute('role', 'alert');
      expect(alert).toHaveTextContent('Could not update the apply. Try again.');
      const stop = screen.getByTestId('apply-to-machine-stop-confirm-button');
      expect(stop).toBeEnabled();
      expect(screen.getByTestId('apply-to-machine-stop-confirm')).toBeInTheDocument();

      await userEvent.click(stop);

      expect(cancelRun).toHaveBeenCalledTimes(2);
    });

    it('moves focus to the dismiss button when the run becomes terminal after a stop', async () => {
      const { rerenderRun } = renderPanel(run({ status: 'running' }));

      await userEvent.click(screen.getByTestId('apply-to-machine-cancel-run'));
      await userEvent.click(screen.getByTestId('apply-to-machine-stop-confirm-button'));

      rerenderRun(run({ status: 'cancelled', canCancel: false }));

      await waitFor(() =>
        expect(screen.getByTestId('apply-to-machine-summary-dismiss')).toHaveFocus()
      );
      expect(root()).toHaveAttribute('role', 'status');
      expect(root()).toHaveAttribute('data-tone', 'neutral');
      expect(screen.getByTestId('apply-to-machine-run-header')).toHaveTextContent(
        'Apply cancelled'
      );
    });

    it('shows the stop body for changed and pending counts', async () => {
      renderPanel(
        run({ status: 'running', counts: { ...ZERO_COUNTS, total: 12, pending: 9, changed: 3 } })
      );

      await userEvent.click(screen.getByTestId('apply-to-machine-cancel-run'));

      expect(screen.getByTestId('apply-to-machine-stop-body')).toHaveTextContent(
        'Chatrooms that already changed stay changed. Stopping prevents more chatrooms from being updated.'
      );
    });
  });

  describe('terminal panel', () => {
    it('renders the complete header, counts, and target rows', () => {
      mocks.paginated.results = [
        job(),
        job({ chatroomId: 'room-beta' as never, displayName: 'Beta', outcome: 'updated' }),
        job({ chatroomId: 'room-gamma' as never, displayName: 'Gamma', outcome: 'unchanged' }),
      ];
      renderPanel(
        run({
          status: 'complete',
          canCancel: false,
          counts: { total: 3, pending: 0, changed: 2, unchanged: 1, skipped: 0, failed: 0 },
        })
      );

      expect(root()).toHaveAttribute('role', 'status');
      expect(root()).toHaveAttribute('data-tone', 'success');
      expect(screen.getByTestId('apply-to-machine-run-header')).toHaveTextContent(
        'Applied to chatrooms on this machine'
      );
      expect(screen.getByTestId('apply-to-machine-run-counts')).toHaveTextContent(
        '2 chatrooms changed · 1 already matched'
      );
      expect(screen.getByTestId('apply-to-machine-summary-row-room-alpha')).toHaveTextContent(
        'TEAM SWITCHED'
      );
      expect(screen.getByTestId('apply-to-machine-summary-row-room-beta')).toHaveTextContent(
        'UPDATED'
      );
      expect(screen.getByTestId('apply-to-machine-summary-row-room-gamma')).toHaveTextContent(
        'UNCHANGED'
      );
    });

    it('renders failed roles verbatim in the error token class', () => {
      mocks.paginated.results = [
        job({
          outcome: 'updated',
          failedRoles: [{ role: 'builder', reason: 'This role runs a custom agent' }],
        }),
      ];
      renderPanel(
        run({
          status: 'complete',
          counts: { total: 1, pending: 0, changed: 1, unchanged: 0, skipped: 0, failed: 0 },
        })
      );

      const roleLine = screen.getByText('builder — This role runs a custom agent');
      expect(roleLine).toHaveClass('text-chatroom-status-error', 'pl-2');
    });

    it('uses an error alert when the complete run has failures', () => {
      renderPanel(
        run({
          status: 'complete',
          counts: { total: 2, pending: 0, changed: 1, unchanged: 0, skipped: 0, failed: 1 },
        })
      );

      expect(root()).toHaveAttribute('role', 'alert');
      expect(root()).toHaveAttribute('data-tone', 'error');
      expect(root()).toHaveClass('border-chatroom-status-error/40');
    });

    it('labels pending jobs NOT APPLIED on a cancelled run with pending counts', () => {
      mocks.paginated.results = [
        job(),
        job({
          chatroomId: 'room-beta' as never,
          displayName: 'Beta',
          status: 'pending',
          outcome: undefined,
        }),
        job({
          chatroomId: 'room-gamma' as never,
          displayName: 'Gamma',
          status: 'pending',
          outcome: undefined,
        }),
      ];
      renderPanel(
        run({
          status: 'cancelled',
          counts: { total: 3, pending: 2, changed: 1, unchanged: 0, skipped: 0, failed: 0 },
        })
      );

      expect(screen.getByTestId('apply-to-machine-run-counts')).toHaveTextContent(
        '1 chatroom changed · 2 not applied'
      );
      const pendingRow = screen.getByTestId('apply-to-machine-summary-row-room-beta');
      expect(pendingRow).toHaveTextContent('NOT APPLIED');
      expect(pendingRow.querySelector('.font-mono')).toHaveClass('text-chatroom-text-muted');
    });

    it('renders the stale-source alert, message, counts, and pending rows', () => {
      mocks.paginated.results = [
        job({ outcome: 'team_switched' }),
        job({
          chatroomId: 'room-beta' as never,
          displayName: 'Beta',
          status: 'pending',
          outcome: undefined,
        }),
      ];
      renderPanel(
        run({
          status: 'stale_source',
          counts: { total: 3, pending: 2, changed: 1, unchanged: 0, skipped: 0, failed: 0 },
        })
      );

      expect(root()).toHaveAttribute('role', 'alert');
      expect(root()).toHaveAttribute('data-tone', 'error');
      expect(screen.getByTestId('apply-to-machine-run-header')).toHaveTextContent('Apply stopped');
      expect(screen.getByTestId('apply-to-machine-run-message')).toHaveTextContent(
        'The current chatroom changed before all chatrooms were updated.'
      );
      expect(screen.getByTestId('apply-to-machine-run-counts')).toHaveTextContent('2 not applied');
      expect(screen.getByTestId('apply-to-machine-summary-row-room-beta')).toHaveTextContent(
        'NOT APPLIED'
      );
    });

    it('renders the failed alert and message', () => {
      renderPanel(run({ status: 'failed' }));

      expect(root()).toHaveAttribute('role', 'alert');
      expect(root()).toHaveAttribute('data-tone', 'error');
      expect(screen.getByTestId('apply-to-machine-run-header')).toHaveTextContent('Apply failed');
      expect(screen.getByTestId('apply-to-machine-run-message')).toHaveTextContent(
        'Could not finish applying to all chatrooms.'
      );
    });

    it('renders the empty complete state with no list and no Load more', () => {
      renderPanel(run({ status: 'complete' }));

      expect(screen.getByTestId('apply-to-machine-run-counts')).toHaveTextContent(
        'No other active chatrooms use this machine.'
      );
      expect(screen.queryByTestId('apply-to-machine-run-targets')).toBeNull();
      expect(screen.queryByTestId('apply-to-machine-load-more')).toBeNull();
    });

    it('renders No chatrooms changed for a cancelled run with no targets', () => {
      renderPanel(run({ status: 'cancelled' }));

      expect(screen.getByTestId('apply-to-machine-run-counts')).toHaveTextContent(
        'No chatrooms changed'
      );
      expect(screen.queryByTestId('apply-to-machine-run-targets')).toBeNull();
    });

    it('renders the skeleton while the first page loads and keeps counts visible', () => {
      mocks.paginated.status = 'LoadingFirstPage';
      renderPanel(
        run({
          status: 'complete',
          counts: { total: 3, pending: 0, changed: 3, unchanged: 0, skipped: 0, failed: 0 },
        })
      );

      const skeleton = screen.getByTestId('apply-to-machine-targets-loading');
      expect(skeleton).toHaveAttribute('role', 'status');
      expect(skeleton).toHaveAttribute('aria-busy', 'true');
      expect(skeleton).toHaveAttribute('aria-label', 'Loading chatrooms');
      const rowsWrapper = skeleton.querySelector('[aria-hidden="true"]');
      expect(rowsWrapper).not.toBeNull();
      expect(rowsWrapper?.children).toHaveLength(3);
      expect(
        skeleton.querySelectorAll('button, a, input, select, textarea, [tabindex]')
      ).toHaveLength(0);
      expect(screen.getByTestId('apply-to-machine-run-counts')).toHaveTextContent(
        '3 chatrooms changed'
      );
    });

    it('calls listTargets with the session and run id and initial page fifty', () => {
      renderPanel(run({ status: 'complete' }));

      expect(mocks.paginatedCalls[0]).toEqual({
        query: 'applyToMachine:listTargets',
        args: { sessionId: 'session-1', runId: 'run-1' },
        opts: { initialNumItems: 50 },
      });
    });

    it('shows Load more when more rows exist and calls loadMore(50)', async () => {
      mocks.paginated = {
        results: [job()],
        status: 'CanLoadMore',
        loadMore: vi.fn(),
      };
      renderPanel(
        run({
          status: 'complete',
          counts: { total: 3, pending: 0, changed: 3, unchanged: 0, skipped: 0, failed: 0 },
        })
      );

      const loadMore = screen.getByTestId('apply-to-machine-load-more');
      expect(loadMore).toHaveTextContent('Load more');
      await userEvent.click(loadMore);

      expect(mocks.paginated.loadMore).toHaveBeenCalledWith(50);
    });

    it('disables Load more and shows a spinner while the next page loads', () => {
      mocks.paginated = {
        results: [job()],
        status: 'LoadingMore',
        loadMore: vi.fn(),
      };
      renderPanel(
        run({
          status: 'complete',
          counts: { total: 3, pending: 0, changed: 3, unchanged: 0, skipped: 0, failed: 0 },
        })
      );

      const loadMore = screen.getByTestId('apply-to-machine-load-more');
      expect(loadMore).toBeDisabled();
      expect(loadMore.querySelector('svg')).toHaveClass('animate-spin');
    });

    it('hides Load more when the list is exhausted', () => {
      renderPanel(
        run({
          status: 'complete',
          counts: { total: 1, pending: 0, changed: 1, unchanged: 0, skipped: 0, failed: 0 },
        })
      );

      expect(screen.queryByTestId('apply-to-machine-load-more')).toBeNull();
    });

    it('dismisses, focuses the trigger, and shows a spinner while pending', async () => {
      let resolve!: (value: ApplyToMachineDismissResult) => void;
      const dismissRun = vi.fn(
        () =>
          new Promise<ApplyToMachineDismissResult>((done) => {
            resolve = done;
          })
      );
      renderPanel(run({ status: 'complete' }), { dismissRun });

      const dismiss = screen.getByTestId('apply-to-machine-summary-dismiss');
      expect(dismiss).toHaveAttribute('aria-label', 'Dismiss apply summary');
      await userEvent.click(dismiss);

      expect(dismissRun).toHaveBeenCalledTimes(1);
      expect(dismiss).toBeDisabled();
      expect(dismiss.querySelector('svg')).toHaveClass('animate-spin');

      await act(async () => {
        resolve({ outcome: 'dismissed' });
      });
      await waitFor(() => expect(trigger()).toHaveFocus());
    });

    it('renders a dismiss error as an alert and re-enables the button', async () => {
      const dismissRun = vi
        .fn<() => Promise<ApplyToMachineDismissResult>>()
        .mockRejectedValueOnce(new Error('transport'));
      renderPanel(run({ status: 'complete' }), { dismissRun });

      await userEvent.click(screen.getByTestId('apply-to-machine-summary-dismiss'));

      const alert = await screen.findByTestId('apply-to-machine-dismiss-error');
      expect(alert).toHaveAttribute('role', 'alert');
      expect(alert).toHaveTextContent('Could not update the apply. Try again.');
      expect(screen.getByTestId('apply-to-machine-summary-dismiss')).toBeEnabled();
    });

    it('shows no alert for still_running and re-enables the button', async () => {
      renderPanel(run({ status: 'complete' }), {
        dismissRun: vi.fn(async () => ({ outcome: 'still_running' as const })),
      });

      await userEvent.click(screen.getByTestId('apply-to-machine-summary-dismiss'));

      await waitFor(() =>
        expect(screen.getByTestId('apply-to-machine-summary-dismiss')).toBeEnabled()
      );
      expect(screen.queryByTestId('apply-to-machine-dismiss-error')).toBeNull();
    });

    it('focuses the trigger on not_found', async () => {
      renderPanel(run({ status: 'complete' }), {
        dismissRun: vi.fn(async () => ({ outcome: 'not_found' as const })),
      });

      await userEvent.click(screen.getByTestId('apply-to-machine-summary-dismiss'));

      await waitFor(() => expect(trigger()).toHaveFocus());
    });

    it('does not steal focus when a terminal run mounts on reload', () => {
      renderPanel(run({ status: 'complete' }));

      expect(screen.getByTestId('apply-to-machine-summary-dismiss')).not.toHaveFocus();
      expect(document.body).toHaveFocus();
    });
  });
});
