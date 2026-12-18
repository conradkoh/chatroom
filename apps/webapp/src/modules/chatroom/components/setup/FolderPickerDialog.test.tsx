import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { FolderPickerDialog } from './FolderPickerDialog';
import { resetOverlayDismissStackForTests } from '../shared/overlayDismissStack';

import type {
  RemoteFolderBrowserListing,
  RemoteFolderBrowserState,
  RemoteFolderSearchState,
} from '@/hooks/useRemoteFolderBrowser';

const IDLE_SEARCH: RemoteFolderSearchState = {
  draft: '',
  query: '',
  phase: 'idle',
  rootPath: null,
  results: [],
  complete: true,
  truncated: false,
  error: null,
};

const LOADING_CAPTION = 'Waiting for folder selection on laptop-m2...';

function makeListing(
  overrides: Partial<RemoteFolderBrowserListing> = {}
): RemoteFolderBrowserListing {
  return {
    path: '/srv/app',
    parentPath: '/srv',
    requestedPath: '/srv/app',
    entries: [{ name: 'alpha' }],
    dirCount: 1,
    fileCount: 0,
    hiddenCount: 0,
    truncated: false,
    complete: true,
    selectable: true,
    fellBack: false,
    ...overrides,
  };
}

function makeBrowser(overrides: Partial<RemoteFolderBrowserState> = {}): RemoteFolderBrowserState {
  return {
    phase: 'ready',
    machineDisplayName: 'laptop-m2',
    listing: makeListing(),
    isNavigating: false,
    showHidden: false,
    filter: '',
    error: null,
    search: IDLE_SEARCH,
    navigate: vi.fn(),
    goUp: vi.fn(),
    goHome: vi.fn(),
    setShowHidden: vi.fn(),
    setFilter: vi.fn(),
    retry: vi.fn(),
    select: vi.fn(),
    cancel: vi.fn(),
    setSearchDraft: vi.fn(),
    submitSearch: vi.fn(),
    clearSearch: vi.fn(),
    retrySearch: vi.fn(),
    activateResult: vi.fn(),
    ...overrides,
  };
}

function renderDialog(overrides: Partial<RemoteFolderBrowserState> = {}) {
  const browser = makeBrowser(overrides);
  const onExit = vi.fn();
  const onClose = vi.fn();
  const returnFocusRef = { current: null as HTMLElement | null };
  render(
    <FolderPickerDialog
      id="panel"
      browser={browser}
      loadingCaption={LOADING_CAPTION}
      onExit={onExit}
      onClose={onClose}
      returnFocusRef={returnFocusRef}
    />
  );
  return { browser, onExit, onClose };
}

describe('FolderPickerDialog', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    resetOverlayDismissStackForTests();
  });

  it('renders a modal dialog named "Browse folders on laptop-m2" with one browser body', () => {
    renderDialog();

    const dialog = screen.getByRole('dialog', { name: 'Browse folders on laptop-m2' });
    expect(dialog).toHaveAttribute('data-testid', 'folder-picker-dialog');
    expect(dialog).toHaveClass('flex!', 'max-h-[min(90dvh,40rem)]', 'min-h-0', 'flex-col');

    for (const utility of [
      'overflow-auto',
      'overflow-y-auto',
      'overflow-hidden',
      'overflow-scroll',
      'overflow-y-scroll',
    ]) {
      expect(dialog).not.toHaveClass(utility);
    }

    expect(document.querySelectorAll('[data-slot="remote-folder-browser-body"]')).toHaveLength(1);
    expect(within(dialog).getByText('Browsing laptop-m2')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Select' })).toBeEnabled();
    expect(within(dialog).queryByRole('button', { name: 'Close' })).toBeNull();
  });

  it('Cancel calls browser.cancel(), onExit("cancel") and does not call onClose', async () => {
    const user = userEvent.setup();
    const { browser, onExit, onClose } = renderDialog();
    const dialog = screen.getByRole('dialog');

    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    expect(browser.cancel).toHaveBeenCalledTimes(1);
    expect(onExit).toHaveBeenCalledWith('cancel');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('Select calls browser.select() and onExit("select") and does not call onClose', async () => {
    const user = userEvent.setup();
    const { browser, onExit, onClose } = renderDialog();
    const dialog = screen.getByRole('dialog');

    await user.click(within(dialog).getByRole('button', { name: 'Select' }));

    expect(browser.select).toHaveBeenCalledTimes(1);
    expect(onExit).toHaveBeenCalledWith('select');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('Escape with a non-empty filter clears the filter and keeps the dialog open', async () => {
    const user = userEvent.setup();
    const { browser, onClose } = renderDialog({ filter: 'web' });

    await user.keyboard('{Escape}');

    expect(browser.setFilter).toHaveBeenCalledWith('');
    expect(browser.cancel).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('Escape with an empty filter cancels the session and closes the dialog', async () => {
    const user = userEvent.setup();
    const { browser, onExit } = renderDialog();

    await user.keyboard('{Escape}');

    expect(browser.cancel).toHaveBeenCalledTimes(1);
    expect(onExit).toHaveBeenCalledWith('cancel');
    expect(browser.select).not.toHaveBeenCalled();
  });

  it('renders the search row and the scope bar in the fill layout with one scroll body', () => {
    const createdAt = new Date(2026, 10, 3, 12, 0, 0).getTime();
    const modifiedAt = new Date(2026, 11, 18, 12, 0, 0).getTime();
    renderDialog({
      search: {
        draft: 'alpha',
        query: 'alpha',
        phase: 'ready',
        rootPath: '/srv/app',
        results: [
          {
            name: 'alpha',
            path: '/srv/app/alpha',
            parentPath: '/srv/projects',
            kind: 'folder',
            createdAt,
            modifiedAt,
          },
        ],
        complete: true,
        truncated: false,
        error: null,
      },
    });

    const dialog = screen.getByRole('dialog', { name: 'Browse folders on laptop-m2' });
    expect(within(dialog).getByRole('textbox', { name: 'Search folders' })).toBeInTheDocument();
    const scope = dialog.querySelector('[data-slot="remote-folder-browser-search-scope"]');
    expect(scope).not.toBeNull();
    expect(scope).toHaveTextContent('“alpha” in /srv/app');
    expect(dialog.querySelectorAll('[data-slot="remote-folder-browser-body"]')).toHaveLength(1);
    const body = dialog.querySelector('[data-slot="remote-folder-browser-body"]') as HTMLElement;
    expect(body).toHaveClass('min-h-0', 'flex-1', 'overflow-y-auto');
    expect(body.contains(scope)).toBe(false);
    expect(within(body).getByRole('button', { name: /^alpha/ })).toBeInTheDocument();
  });

  it('a Base UI dismissal calls onClose and never selects', async () => {
    const { browser, onClose } = renderDialog();
    const overlay = document.querySelector('[data-slot="dialog-overlay"]') as Element;
    expect(overlay).not.toBeNull();

    fireEvent.pointerDown(overlay);
    fireEvent.pointerUp(overlay);
    fireEvent.click(overlay);

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(browser.select).not.toHaveBeenCalled();
  });
});
