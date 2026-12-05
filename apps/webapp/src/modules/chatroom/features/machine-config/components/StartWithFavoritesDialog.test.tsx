import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { StartWithFavoritesDialog } from './StartWithFavoritesDialog';
import type {
  FavoriteOffer,
  StartWithFavoritesDialogProps,
} from '../hooks/useStartAgentsWithFavorites';

const EXPLANATION =
  "Use favourites saves them as these agents' configuration, so future starts use them too. Start with current keeps every agent as it is.";

const WS_1 = 'ws-1' as FavoriteOffer['workspaceId'];
const WS_2 = 'ws-2' as FavoriteOffer['workspaceId'];

const offer = (overrides: Partial<FavoriteOffer> = {}): FavoriteOffer => ({
  workspaceId: WS_1,
  workspaceLabel: 'host-a:/repo',
  role: 'builder',
  kind: 'change',
  favourite: { agentHarness: 'pi-sdk', model: 'gpt-5.6-terra[reasoning=high]' },
  previous: { agentHarness: 'opencode-sdk', model: 'claude-opus-4-8[effort=high]' },
  expectedRequestId: 'req-1',
  ...overrides,
});

const configureOffer = (overrides: Partial<FavoriteOffer> = {}): FavoriteOffer =>
  offer({
    kind: 'configure',
    previous: null,
    expectedRequestId: null,
    reason: {
      code: 'incomplete_saved_configuration',
      message: 'Saved launch configuration is incomplete',
    },
    ...overrides,
  });

/** Default props with a fresh mock for every callback. */
function makeProps(
  overrides: Partial<StartWithFavoritesDialogProps> = {}
): StartWithFavoritesDialogProps {
  return {
    open: true,
    phase: 'prompt',
    offers: [offer()],
    planWorkspaceCount: 1,
    failures: [],
    onUseFavourites: vi.fn(),
    onStartWithCurrent: vi.fn(),
    onStartAnyway: vi.fn(),
    onRecheck: vi.fn(),
    onCancel: vi.fn(),
    ...overrides,
  };
}

/** Renders the dialog with default props and returns every callback mock. */
function renderDialog(overrides: Partial<StartWithFavoritesDialogProps> = {}) {
  const props = makeProps(overrides);
  const view = render(<StartWithFavoritesDialog {...props} />);
  return { ...view, props };
}

const arrowIn = (row: HTMLElement) => row.querySelector('svg.lucide-arrow-right');

describe('StartWithFavoritesDialog', () => {
  it.each(['start', 'message'] as const)('%s context keeps only the body scrollable', (context) => {
    renderDialog({ context });

    const dialog = screen.getByTestId('start-favourites-dialog');
    const description = dialog.querySelector('[data-slot="alert-dialog-description"]');
    const header = dialog.querySelector('[data-slot="alert-dialog-header"]');
    const footer = screen
      .getByTestId('start-favourites-use')
      .closest('[data-slot="alert-dialog-footer"]');

    expect(dialog).toHaveClass('flex', 'flex-col', 'overflow-hidden', 'min-h-0');
    expect(dialog).not.toHaveClass('grid');
    expect(description).not.toBeNull();
    expect(description).toHaveClass('min-h-0', 'flex-1', 'overflow-y-auto');
    expect(description?.parentElement).toBe(dialog);
    expect(description?.closest('[data-slot="alert-dialog-header"]')).toBeNull();
    expect(header).toHaveClass('shrink-0');
    expect(header).toContainElement(dialog.querySelector('[data-slot="alert-dialog-title"]'));
    expect(footer).toHaveClass('shrink-0');
  });

  it('keeps the singular change-only intro', () => {
    renderDialog();

    expect(screen.getByText('1 agent is not using its top favourite model.')).toBeInTheDocument();
  });

  it('keeps the plural change-only intro', () => {
    renderDialog({ offers: [offer(), offer({ role: 'reviewer' })] });

    expect(
      screen.getByText('2 agents are not using their top favourite models.')
    ).toBeInTheDocument();
  });

  it('describes configure-only offers', () => {
    renderDialog({ offers: [configureOffer()] });

    expect(
      screen.getByText('1 agent is not configured from your top favourite yet.')
    ).toBeInTheDocument();
  });

  it('describes a mixed plan from its two counts', () => {
    renderDialog({ offers: [offer(), configureOffer({ role: 'planner' })] });

    expect(
      screen.getByText('1 agent will change to its top favourite; 1 will be configured from it.')
    ).toBeInTheDocument();
  });

  it('renders a change row as previous → star favourite', () => {
    renderDialog();

    const row = screen.getByTestId('start-favourites-row');
    expect(row).toHaveTextContent('builder');
    expect(row).toHaveTextContent('opencode-sdk · Claude Opus 4.8 [high]');
    expect(row).toHaveTextContent('pi-sdk · Gpt 5.6 Terra [high]');
    expect(arrowIn(row)).not.toBeNull();
  });

  it('renders a configure row with its reason verbatim and no arrow', () => {
    renderDialog({ offers: [configureOffer()] });

    const row = screen.getByTestId('start-favourites-row');
    expect(row).toHaveTextContent('will be configured from your top favourite:');
    expect(row).toHaveTextContent('pi-sdk · Gpt 5.6 Terra [high]');
    expect(screen.getByTestId('start-favourites-reason')).toHaveTextContent(
      'Saved launch configuration is incomplete'
    );
    expect(arrowIn(row)).toBeNull();
  });

  it('shows workspace labels only when the plan covers more than one workspace', () => {
    const two = {
      offers: [offer(), offer({ role: 'reviewer', workspaceId: WS_2 })],
    };
    const { props, unmount } = renderDialog(two);

    expect(screen.queryByText('· host-a:/repo')).toBeNull();
    unmount();

    render(<StartWithFavoritesDialog {...props} planWorkspaceCount={2} />);

    expect(screen.getAllByText('· host-a:/repo')).toHaveLength(2);
  });

  it('uses the design widths and scrolls only the offer list', () => {
    renderDialog();

    const content = screen.getByTestId('start-favourites-dialog');
    expect(content).toHaveClass('data-[size=default]:max-w-[calc(100%-2rem)]');
    expect(content).toHaveClass('data-[size=default]:sm:max-w-lg');

    const list = screen.getByRole('list');
    expect(list).toHaveClass('max-h-[32dvh]', 'sm:max-h-[40dvh]', 'overflow-y-auto');
  });

  it('renders the explanation and the three prompt actions', () => {
    renderDialog();

    expect(screen.getByText(EXPLANATION)).toBeInTheDocument();
    expect(screen.getByTestId('start-favourites-cancel')).toHaveClass('w-full');
    expect(screen.getByTestId('start-favourites-current')).toHaveClass('w-full');
    expect(screen.getByTestId('start-favourites-use')).toHaveClass('w-full');
  });

  it('calls the matching callback for each prompt action', () => {
    const { props } = renderDialog();

    fireEvent.click(screen.getByTestId('start-favourites-use'));
    expect(props.onUseFavourites).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('start-favourites-current'));
    expect(props.onStartWithCurrent).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('start-favourites-cancel'));
    expect(props.onCancel).toHaveBeenCalledTimes(1);

    expect(props.onStartAnyway).not.toHaveBeenCalled();
    expect(props.onRecheck).not.toHaveBeenCalled();
  });

  it('puts initial focus on the primary prompt action', async () => {
    renderDialog();

    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByTestId('start-favourites-use'))
    );
  });

  it('Escape cancels in prompt', () => {
    const { props } = renderDialog();

    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });

    expect(props.onCancel).toHaveBeenCalledTimes(1);
  });

  it('Escape is ignored while applying, starting or rechecking', () => {
    for (const phase of ['applying', 'starting', 'rechecking'] as const) {
      const { props, unmount } = renderDialog({ phase, offers: [offer()] });

      fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });

      expect(props.onCancel).not.toHaveBeenCalled();
      unmount();
    }
  });

  it('disables every action and labels the primary while applying', () => {
    const applying = renderDialog({ phase: 'applying' });

    expect(screen.getByTestId('start-favourites-use')).toHaveTextContent('Applying…');
    expect(screen.getByTestId('start-favourites-use')).toBeDisabled();
    expect(screen.getByTestId('start-favourites-current')).toBeDisabled();
    expect(screen.getByTestId('start-favourites-cancel')).toBeDisabled();
    applying.unmount();

    renderDialog({ phase: 'starting' });

    expect(screen.getByTestId('start-favourites-use')).toHaveTextContent('Starting…');
    expect(screen.getByTestId('start-favourites-use')).toBeDisabled();
    expect(screen.getByTestId('start-favourites-current')).toBeDisabled();
    expect(screen.getByTestId('start-favourites-cancel')).toBeDisabled();
  });

  it('swaps the body to the stale-team message with Cancel and Recheck', () => {
    const { props } = renderDialog({ phase: 'stale-team' });

    expect(
      screen.getByText(
        'The active team changed while you were reviewing. Your favourites were not applied.'
      )
    ).toBeInTheDocument();
    expect(screen.queryAllByTestId('start-favourites-row')).toHaveLength(0);
    expect(screen.getByTestId('start-favourites-recheck')).toHaveTextContent('Recheck');
    expect(screen.getByTestId('start-favourites-cancel')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('start-favourites-recheck'));
    expect(props.onRecheck).toHaveBeenCalledTimes(1);
    expect(props.onCancel).not.toHaveBeenCalled();
  });

  it('disables both stale actions and shows Checking… while rechecking', async () => {
    renderDialog({ phase: 'rechecking' });

    expect(screen.getByTestId('start-favourites-recheck')).toHaveTextContent('Checking…');
    expect(screen.getByTestId('start-favourites-recheck')).toBeDisabled();
    expect(screen.getByTestId('start-favourites-cancel')).toBeDisabled();

    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByTestId('start-favourites-recheck'))
    );
  });

  it('apply-error lists failures without workspace labels for one workspace', () => {
    renderDialog({
      phase: 'apply-error',
      offers: [offer(), offer({ role: 'reviewer' })],
      failures: [
        {
          role: 'reviewer',
          workspaceId: 'ws-1',
          workspaceLabel: 'host-a:/repo',
          message: "Agent harness 'cursor-sdk' is not available on this machine",
        },
      ],
    });

    expect(screen.getByText('Could not apply 1 of 2 favourites')).toBeInTheDocument();
    expect(
      screen.getByText("reviewer: Agent harness 'cursor-sdk' is not available on this machine")
    ).toBeInTheDocument();
    expect(screen.queryByTestId('start-favourites-use')).toBeNull();
    expect(screen.queryByTestId('start-favourites-current')).toBeNull();
    expect(screen.getByTestId('start-favourites-start-anyway')).toHaveTextContent('Start anyway');
  });

  it('apply-error adds the workspace label when several workspaces are covered', () => {
    renderDialog({
      phase: 'apply-error',
      planWorkspaceCount: 2,
      failures: [
        {
          role: 'reviewer',
          workspaceId: 'ws-2',
          workspaceLabel: 'host-a:/repo',
          message: 'boom',
        },
      ],
    });

    expect(screen.getByText('reviewer (host-a:/repo): boom')).toBeInTheDocument();
  });

  it('apply-error initial focus is Start anyway', async () => {
    renderDialog({
      phase: 'apply-error',
      failures: [
        {
          role: 'reviewer',
          workspaceId: 'ws-1',
          workspaceLabel: 'host-a:/repo',
          message: 'boom',
        },
      ],
    });

    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByTestId('start-favourites-start-anyway'))
    );
  });

  it('clicking Start anyway calls onStartAnyway', () => {
    const { props } = renderDialog({
      phase: 'apply-error',
      failures: [
        {
          role: 'reviewer',
          workspaceId: 'ws-1',
          workspaceLabel: 'host-a:/repo',
          message: 'boom',
        },
      ],
    });

    fireEvent.click(screen.getByTestId('start-favourites-start-anyway'));

    expect(props.onStartAnyway).toHaveBeenCalledTimes(1);
    expect(props.onCancel).not.toHaveBeenCalled();
  });

  it('interacting inside the dialog does not reach a parent click, keydown, context-menu or press handler', () => {
    const parent = {
      onClick: vi.fn(),
      onKeyDown: vi.fn(),
      onContextMenu: vi.fn(),
      onPointerDown: vi.fn(),
      onMouseDown: vi.fn(),
      onTouchStart: vi.fn(),
    };

    render(
      <div {...parent}>
        <StartWithFavoritesDialog {...makeProps()} />
      </div>
    );

    const row = screen.getByTestId('start-favourites-row');
    fireEvent.click(row);
    fireEvent.contextMenu(row);
    fireEvent.pointerDown(row);
    fireEvent.mouseDown(row);
    fireEvent.touchStart(row);
    fireEvent.click(screen.getByText('Start agents with your favourite models?'));
    fireEvent.keyDown(screen.getByTestId('start-favourites-use'), { key: 'Enter' });

    for (const handler of Object.values(parent)) expect(handler).not.toHaveBeenCalled();

    const overlay = document.querySelector('[data-slot="alert-dialog-overlay"]');
    expect(overlay).not.toBeNull();
    fireEvent.click(overlay as Element);

    expect(parent.onClick).not.toHaveBeenCalled();
  });

  it('renders nothing when closed', () => {
    renderDialog({ open: false });

    expect(screen.queryByTestId('start-favourites-dialog')).toBeNull();
  });

  describe('message context', () => {
    it('shows message copy and reassurance', () => {
      renderDialog({ context: 'message' });
      expect(screen.getByText('Send with your favourite models?')).toBeInTheDocument();
      expect(screen.getByTestId('start-favourites-cancel')).toHaveTextContent('Cancel');
      expect(screen.getByTestId('start-favourites-current')).toHaveTextContent('Send with current');
      expect(screen.getByTestId('start-favourites-use')).toHaveTextContent('Use favourites & send');
      expect(
        screen.getByText(
          'Your message is not sent until you choose. Cancel keeps it in the composer.'
        )
      ).toBeInTheDocument();
      expect(screen.getByText(/1 agent starts when you send this message\./)).toBeInTheDocument();
    });

    it('counts all message wake offers in the intro', () => {
      renderDialog({ context: 'message', offers: [offer(), offer({ role: 'specifier' })] });
      expect(screen.getByText(/2 agents start when you send this message\./)).toBeInTheDocument();
    });

    it('uses send labels while saving and starts the message after partial apply failure', () => {
      const { rerender } = renderDialog({ context: 'message', phase: 'applying' });
      expect(screen.getByTestId('start-favourites-use')).toHaveTextContent('Saving favourites…');
      rerender(
        <StartWithFavoritesDialog
          {...makeProps({
            context: 'message',
            phase: 'apply-error',
            failures: [
              {
                role: 'builder',
                workspaceId: WS_1,
                workspaceLabel: 'host-a:/repo',
                message: 'unavailable',
              },
            ],
          })}
        />
      );
      expect(screen.getByTestId('start-favourites-start-anyway')).toHaveTextContent('Send anyway');
      expect(screen.getByText(/Your message is not sent yet\./)).toBeInTheDocument();
    });
  });
});
