import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FormEvent } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RemoteFolderBrowser } from './RemoteFolderBrowser';
import { resetOverlayDismissStackForTests } from '../shared/overlayDismissStack';

import type {
  RemoteFolderBrowserListing,
  RemoteFolderBrowserState,
  RemoteFolderSearchResult,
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

const LOADING_CAPTION = 'Waiting for folder selection on laptop...';

function makeListing(
  overrides: Partial<RemoteFolderBrowserListing> = {}
): RemoteFolderBrowserListing {
  return {
    path: '/srv/app',
    parentPath: '/srv',
    requestedPath: '/srv/app',
    entries: [{ name: 'alpha' }, { name: 'beta', symlink: true }, { name: 'gamma' }],
    dirCount: 12,
    fileCount: 3,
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

function renderPanel(browser: RemoteFolderBrowserState, onExit = vi.fn()) {
  render(
    <RemoteFolderBrowser
      id="panel"
      loadingCaption={LOADING_CAPTION}
      browser={browser}
      onExit={onExit}
    />
  );
  return { onExit };
}

function footerStatus(text: string): HTMLElement {
  return screen.getByText(text);
}

const NOV_3_2026 = new Date(2026, 10, 3, 12, 0, 0).getTime();
const DEC_18_2026 = new Date(2026, 11, 18, 12, 0, 0).getTime();
const JAN_2_2027 = new Date(2027, 0, 2, 12, 0, 0).getTime();

function makeSearchResult(
  overrides: Partial<RemoteFolderSearchResult> = {}
): RemoteFolderSearchResult {
  return {
    name: 'alpha',
    path: '/srv/app/alpha',
    parentPath: '/srv/projects',
    kind: 'folder',
    createdAt: NOV_3_2026,
    modifiedAt: DEC_18_2026,
    ...overrides,
  };
}

function makeSearch(overrides: Partial<RemoteFolderSearchState> = {}): RemoteFolderSearchState {
  return { ...IDLE_SEARCH, ...overrides };
}

describe('RemoteFolderBrowser', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    resetOverlayDismissStackForTests();
  });

  it('loading: shows the caption, five skeletons, and disables every control', () => {
    const browser = makeBrowser({ phase: 'loading', listing: null });
    const { container } = render(
      <RemoteFolderBrowser
        id="panel"
        loadingCaption={LOADING_CAPTION}
        browser={browser}
        onExit={vi.fn()}
      />
    );

    expect(screen.getByText(LOADING_CAPTION)).toBeInTheDocument();
    expect(container.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(5);
    expect(screen.getByRole('button', { name: 'Up one folder' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Home folder' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Refresh folder' })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: 'Filter folders' })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: 'Search folders' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Show hidden' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Select' })).toBeDisabled();
    expect(footerStatus('Loading folders…')).toBeInTheDocument();
  });

  it('ready: lists folders with a Link badge for symlinks, counts, and an enabled Select', () => {
    renderPanel(makeBrowser());

    expect(screen.getByRole('button', { name: 'alpha' })).toBeInTheDocument();
    const beta = screen.getByRole('button', { name: /beta/ });
    expect(within(beta).getByText('Link')).toBeInTheDocument();
    expect(screen.getByText('12 folders', { exact: true })).toBeInTheDocument();
    expect(screen.getByText(/3 files/, { selector: 'span' })).toBeInTheDocument();
    expect(screen.getByText('Folder: /srv/app')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Select' })).toBeEnabled();
  });

  it('ready with a null listing renders the loading body, not an empty list', () => {
    const { container } = render(
      <RemoteFolderBrowser
        id="panel"
        loadingCaption={LOADING_CAPTION}
        browser={makeBrowser({ listing: null })}
        onExit={vi.fn()}
      />
    );

    expect(screen.getByText(LOADING_CAPTION)).toBeInTheDocument();
    expect(container.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(5);
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('navigating: keeps the rows, shows the progress bar, marks the list busy, and disables Select', () => {
    renderPanel(
      makeBrowser({
        isNavigating: true,
        listing: makeListing({ path: '/srv/app/web' }),
      })
    );

    expect(screen.getByRole('button', { name: 'alpha' })).toBeInTheDocument();
    expect(screen.getByTestId('remote-folder-browser-progress')).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Folders in /srv/app/web' })).toHaveAttribute(
      'aria-busy',
      'true'
    );
    expect(screen.getByRole('button', { name: 'Select' })).toBeDisabled();
    expect(footerStatus('Loading /srv/app/web…')).toBeInTheDocument();
  });

  it('clicking a row navigates to its full path, which is also the row title', async () => {
    const user = userEvent.setup();
    const browser = makeBrowser();
    renderPanel(browser);

    const alpha = screen.getByRole('button', { name: 'alpha' });
    expect(alpha).toHaveAttribute('title', '/srv/app/alpha');
    await user.click(alpha);

    expect(browser.navigate).toHaveBeenCalledWith('/srv/app/alpha');
  });

  it('Enter on a focused row navigates into it', async () => {
    const user = userEvent.setup();
    const browser = makeBrowser();
    renderPanel(browser);

    screen.getByRole('button', { name: 'alpha' }).focus();
    await user.keyboard('{Enter}');

    expect(browser.navigate).toHaveBeenCalledWith('/srv/app/alpha');
  });

  it('Backspace in the list goes up, and does nothing at the top', async () => {
    const user = userEvent.setup();
    const browser = makeBrowser();
    const { unmount } = render(
      <RemoteFolderBrowser
        id="panel"
        loadingCaption={LOADING_CAPTION}
        browser={browser}
        onExit={vi.fn()}
      />
    );
    screen.getByRole('button', { name: 'alpha' }).focus();
    await user.keyboard('{Backspace}');
    expect(browser.goUp).toHaveBeenCalledTimes(1);
    unmount();

    const top = makeBrowser({ listing: makeListing({ parentPath: null }) });
    renderPanel(top);
    screen.getByRole('button', { name: 'alpha' }).focus();
    await user.keyboard('{Backspace}');
    expect(top.goUp).not.toHaveBeenCalled();
  });

  it('ArrowDown moves focus to the next row; Home and End move to the first and last', async () => {
    const user = userEvent.setup();
    renderPanel(makeBrowser());

    screen.getByRole('button', { name: 'alpha' }).focus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('button', { name: /beta/ })).toHaveFocus();

    await user.keyboard('{End}');
    expect(screen.getByRole('button', { name: 'gamma' })).toHaveFocus();

    await user.keyboard('{Home}');
    expect(screen.getByRole('button', { name: 'alpha' })).toHaveFocus();
  });

  it('a new folder focuses its first row when focus was in the list', () => {
    const { rerender } = render(
      <RemoteFolderBrowser
        id="panel"
        loadingCaption={LOADING_CAPTION}
        browser={makeBrowser()}
        onExit={vi.fn()}
      />
    );
    screen.getByRole('button', { name: 'gamma' }).focus();

    rerender(
      <RemoteFolderBrowser
        id="panel"
        loadingCaption={LOADING_CAPTION}
        browser={makeBrowser({
          listing: makeListing({
            path: '/srv/app/alpha',
            entries: [{ name: 'nested' }],
            dirCount: 1,
            fileCount: 0,
          }),
        })}
        onExit={vi.fn()}
      />
    );

    expect(screen.getByRole('button', { name: 'nested' })).toHaveFocus();
  });

  it('a new folder leaves focus alone when focus was outside the list', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <RemoteFolderBrowser
        id="panel"
        loadingCaption={LOADING_CAPTION}
        browser={makeBrowser()}
        onExit={vi.fn()}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Refresh folder' }));

    rerender(
      <RemoteFolderBrowser
        id="panel"
        loadingCaption={LOADING_CAPTION}
        browser={makeBrowser({
          listing: makeListing({ path: '/srv/other', entries: [{ name: 'x' }], dirCount: 1 }),
        })}
        onExit={vi.fn()}
      />
    );

    expect(screen.getByRole('button', { name: 'Refresh folder' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'x' })).not.toHaveFocus();
  });

  it('typing in the filter calls setFilter, and Enter there never submits the parent form', async () => {
    const user = userEvent.setup();
    const browser = makeBrowser();
    const onSubmit = vi.fn((event: FormEvent) => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <RemoteFolderBrowser
          id="panel"
          loadingCaption={LOADING_CAPTION}
          browser={browser}
          onExit={vi.fn()}
        />
      </form>
    );

    const filter = screen.getByRole('textbox', { name: 'Filter folders' });
    fireEvent.change(filter, { target: { value: 'web' } });
    expect(browser.setFilter).toHaveBeenCalledWith('web');

    filter.focus();
    await user.keyboard('{Enter}');
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('the hidden toggle calls setShowHidden and reflects the pressed state', async () => {
    const user = userEvent.setup();
    const browser = makeBrowser({ listing: makeListing({ hiddenCount: 4 }) });
    const { unmount } = render(
      <RemoteFolderBrowser
        id="panel"
        loadingCaption={LOADING_CAPTION}
        browser={browser}
        onExit={vi.fn()}
      />
    );
    const toggle = screen.getByRole('button', { name: 'Show hidden · 4' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await user.click(toggle);
    expect(browser.setShowHidden).toHaveBeenCalledWith(true);
    unmount();

    renderPanel(makeBrowser({ showHidden: true }));
    const hide = screen.getByRole('button', { name: 'Hide hidden' });
    expect(hide).toHaveAttribute('aria-pressed', 'true');
  });

  it('Select calls select() and reports the select exit', async () => {
    const user = userEvent.setup();
    const browser = makeBrowser();
    const { onExit } = renderPanel(browser);

    await user.click(screen.getByRole('button', { name: 'Select' }));

    expect(browser.select).toHaveBeenCalledTimes(1);
    expect(onExit).toHaveBeenCalledWith('select');
  });

  it('on the root, Select is disabled, explains why, and is linked to the reason', async () => {
    const user = userEvent.setup();
    const browser = makeBrowser({
      listing: makeListing({ path: '/', parentPath: null, selectable: false }),
    });
    renderPanel(browser);

    const select = screen.getByRole('button', { name: 'Select' });
    const reason = footerStatus("The root folder can't be a workspace. Open a folder inside it.");
    expect(select).toBeDisabled();
    expect(select).toHaveAttribute('aria-describedby', reason.id);
    await user.click(select);
    expect(browser.select).not.toHaveBeenCalled();
  });

  it('Cancel calls cancel() and reports the cancel exit', async () => {
    const user = userEvent.setup();
    const browser = makeBrowser();
    const { onExit } = renderPanel(browser);

    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(browser.cancel).toHaveBeenCalledTimes(1);
    expect(onExit).toHaveBeenCalledWith('cancel');
  });

  it('Escape clears a non-empty filter first and keeps the panel open', async () => {
    const user = userEvent.setup();
    const browser = makeBrowser({ filter: 'web' });
    const { onExit } = renderPanel(browser);

    await user.keyboard('{Escape}');

    expect(browser.setFilter).toHaveBeenCalledWith('');
    expect(browser.cancel).not.toHaveBeenCalled();
    expect(onExit).not.toHaveBeenCalled();
  });

  it('Escape with an empty filter cancels the browser', async () => {
    const user = userEvent.setup();
    const browser = makeBrowser();
    const { onExit } = renderPanel(browser);

    await user.keyboard('{Escape}');

    expect(browser.cancel).toHaveBeenCalledTimes(1);
    expect(onExit).toHaveBeenCalledWith('cancel');
  });

  it('error with a listing: shows the alert and Retry, keeps the rows, and leaves Select enabled', async () => {
    const user = userEvent.setup();
    const browser = makeBrowser({
      phase: 'error',
      error: { code: 'READ_FAILED', message: 'denied', path: '/Users/me/private' },
    });
    renderPanel(browser);

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(
      'Could not read /Users/me/private. Try again or choose another folder.'
    );
    expect(screen.getByRole('button', { name: 'alpha' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Select' })).toBeEnabled();

    await user.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(browser.retry).toHaveBeenCalledTimes(1);
  });

  it('error without a listing: shows the error body with Try again and the footer reason', async () => {
    const user = userEvent.setup();
    const browser = makeBrowser({
      phase: 'error',
      listing: null,
      error: { code: 'READ_FAILED', message: 'denied', path: '/srv/app' },
    });
    renderPanel(browser);

    expect(
      screen.getByText('Could not read /srv/app. Try again or choose another folder.')
    ).toBeInTheDocument();
    expect(
      footerStatus('This folder could not be read. Try again or type a path.')
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(browser.retry).toHaveBeenCalledTimes(1);
  });

  it('no-response without a listing: shows the body, Try again, and the footer reason', async () => {
    const user = userEvent.setup();
    const browser = makeBrowser({ phase: 'no-response', listing: null });
    renderPanel(browser);

    expect(
      screen.getByText(
        'laptop-m2 did not answer within 15 seconds. Its daemon may be offline, or its CLI may be too old to browse folders.'
      )
    ).toBeInTheDocument();
    expect(footerStatus('No response from laptop-m2. Try again.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(browser.retry).toHaveBeenCalledTimes(1);
  });

  it('no-response with a listing: shows the notice, keeps the rows, and disables Select', async () => {
    const user = userEvent.setup();
    const browser = makeBrowser({ phase: 'no-response', isNavigating: true });
    renderPanel(browser);

    const notice = screen.getByRole('alert');
    expect(notice).toHaveTextContent(
      'laptop-m2 did not answer within 15 seconds. The folder list may be out of date.'
    );
    expect(screen.getByRole('button', { name: 'alpha' })).toBeInTheDocument();
    expect(
      footerStatus('No response from laptop-m2. Try again to choose a folder.')
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Select' })).toBeDisabled();
    await user.click(within(notice).getByRole('button', { name: 'Try again' }));
    expect(browser.retry).toHaveBeenCalledTimes(1);
  });

  it('a fellBack listing shows the nearest-folder notice', () => {
    renderPanel(
      makeBrowser({
        listing: makeListing({
          path: '/srv',
          requestedPath: '/srv/missing',
          fellBack: true,
        }),
      })
    );

    expect(
      screen.getByText('/srv/missing does not exist. Showing /srv, the nearest folder that does.')
    ).toBeInTheDocument();
  });

  it('an incomplete scan shows the early-stop warning', () => {
    renderPanel(makeBrowser({ listing: makeListing({ complete: false }) }));

    expect(
      screen.getByText(
        'The scan stopped early, so some folders may be missing. Filter only searches folders already scanned; type a full path to open one directly.'
      )
    ).toBeInTheDocument();
  });

  it('a truncated listing shows the first-N notice using the entry count and the folder count', () => {
    renderPanel(makeBrowser({ listing: makeListing({ truncated: true }) }));

    expect(
      screen.getByText('Showing the first 3 of 12 folders. Type in Filter to narrow the list.')
    ).toBeInTheDocument();
  });

  it('ended: shows the ended body and Reopen, disables the controls, and hides every notice', async () => {
    const user = userEvent.setup();
    const browser = makeBrowser({
      phase: 'ended',
      error: { code: 'READ_FAILED', message: 'x', path: '/srv/app' },
      listing: makeListing({ truncated: true, complete: false }),
    });
    renderPanel(browser);

    expect(
      screen.getByText(
        'This folder browser session ended after 10 minutes of inactivity, or was removed.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('list', { name: /Folders in/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Up one folder' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Home folder' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Refresh folder' })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: 'Filter folders' })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: 'Search folders' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Select' })).toBeDisabled();
    expect(footerStatus('This session ended. Reopen to choose a folder.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Reopen' }));
    expect(browser.retry).toHaveBeenCalledTimes(1);
  });

  it('layout="inline" (default) keeps the 50dvh-capped body', () => {
    const { container } = render(
      <RemoteFolderBrowser
        id="panel"
        loadingCaption={LOADING_CAPTION}
        browser={makeBrowser()}
        onExit={vi.fn()}
      />
    );
    const body = container.querySelector('[data-slot="remote-folder-browser-body"]');
    expect(body).toHaveClass('h-[min(18rem,50dvh)]', 'min-h-40', 'overflow-y-auto');
    expect(body).not.toHaveClass('flex-1');
  });

  it('layout="fill" drops the fixed body height, flexes the body, and does not scroll the page', () => {
    const { container } = render(
      <RemoteFolderBrowser
        id="panel"
        layout="fill"
        loadingCaption={LOADING_CAPTION}
        browser={makeBrowser()}
        onExit={vi.fn()}
      />
    );
    const body = container.querySelector('[data-slot="remote-folder-browser-body"]');
    expect(body).toHaveClass('min-h-0', 'flex-1', 'overflow-y-auto');
    expect(body).not.toHaveClass('h-[min(18rem,50dvh)]');
    expect(container.querySelector('[data-slot="remote-folder-browser"]')).toHaveClass('flex-1');
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
  });

  describe('empty variants', () => {
    it('variant A: a filter that matches nothing offers Clear filter', async () => {
      const user = userEvent.setup();
      const browser = makeBrowser({
        filter: 'web',
        listing: makeListing({ entries: [], dirCount: 0, fileCount: 2 }),
      });
      renderPanel(browser);

      expect(screen.getByText('No folders match “web”.')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Clear filter' }));
      expect(browser.setFilter).toHaveBeenCalledWith('');
    });

    it('variant B: an empty folder says so and points at Select', () => {
      renderPanel(
        makeBrowser({
          listing: makeListing({ entries: [], dirCount: 0, fileCount: 0, hiddenCount: 0 }),
        })
      );

      expect(screen.getByText('No subfolders here.')).toBeInTheDocument();
      expect(screen.getByText('Select this folder, or go up one level.')).toBeInTheDocument();
    });

    it('variant C: only hidden items offers Show hidden', async () => {
      const user = userEvent.setup();
      const browser = makeBrowser({
        listing: makeListing({ entries: [], dirCount: 0, fileCount: 0, hiddenCount: 3 }),
      });
      renderPanel(browser);

      expect(screen.getByText('No visible subfolders. 3 hidden items.')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Show hidden' }));
      expect(browser.setShowHidden).toHaveBeenCalledWith(true);
    });

    it('variant D: files but no subfolders explains the files', () => {
      renderPanel(
        makeBrowser({
          listing: makeListing({ entries: [], dirCount: 0, fileCount: 5, hiddenCount: 0 }),
        })
      );

      expect(screen.getByText('No subfolders. This folder has 5 files.')).toBeInTheDocument();
    });
  });

  describe('search mode', () => {
    function renderSearch(
      search: Partial<RemoteFolderSearchState>,
      overrides: Partial<RemoteFolderBrowserState> = {}
    ) {
      const browser = makeBrowser({ search: makeSearch(search), ...overrides });
      const onExit = vi.fn();
      const view = render(
        <RemoteFolderBrowser
          id="panel"
          loadingCaption={LOADING_CAPTION}
          browser={browser}
          onExit={onExit}
        />
      );
      return { browser, onExit, ...view };
    }

    it('typing calls setSearchDraft and never submits; an empty or whitespace draft disables Search', () => {
      const browser = makeBrowser();
      const { rerender } = render(
        <RemoteFolderBrowser
          id="panel"
          loadingCaption={LOADING_CAPTION}
          browser={browser}
          onExit={vi.fn()}
        />
      );

      const input = screen.getByRole('textbox', { name: 'Search folders' });
      expect(input).toHaveAttribute('placeholder', 'Search in /srv/app');
      expect(screen.getByRole('button', { name: 'Search' })).toBeDisabled();

      fireEvent.change(input, { target: { value: 'alpha' } });
      expect(browser.setSearchDraft).toHaveBeenCalledWith('alpha');
      expect(browser.submitSearch).not.toHaveBeenCalled();

      rerender(
        <RemoteFolderBrowser
          id="panel"
          loadingCaption={LOADING_CAPTION}
          browser={makeBrowser({ search: makeSearch({ draft: '   ' }) })}
          onExit={vi.fn()}
        />
      );
      expect(screen.getByRole('button', { name: 'Search' })).toBeDisabled();
    });

    it('Enter in the search field submits once without submitting the host form; the Search button submits', async () => {
      const user = userEvent.setup();
      const browser = makeBrowser({ search: makeSearch({ draft: 'alpha' }) });
      const onSubmit = vi.fn((event: FormEvent) => event.preventDefault());
      render(
        <form onSubmit={onSubmit}>
          <RemoteFolderBrowser
            id="panel"
            loadingCaption={LOADING_CAPTION}
            browser={browser}
            onExit={vi.fn()}
          />
        </form>
      );

      const input = screen.getByRole('textbox', { name: 'Search folders' });
      input.focus();
      await user.keyboard('{Enter}');
      expect(browser.submitSearch).toHaveBeenCalledTimes(1);
      expect(onSubmit).not.toHaveBeenCalled();

      await user.click(screen.getByRole('button', { name: 'Search' }));
      expect(browser.submitSearch).toHaveBeenCalledTimes(2);
    });

    it('Enter with a whitespace draft does not submit', async () => {
      const user = userEvent.setup();
      const browser = makeBrowser({ search: makeSearch({ draft: '   ' }) });
      renderPanel(browser);

      screen.getByRole('textbox', { name: 'Search folders' }).focus();
      await user.keyboard('{Enter}');
      expect(browser.submitSearch).not.toHaveBeenCalled();
    });

    it('disables Search while searching, and the input when ended or without a listing', () => {
      const { unmount } = renderSearch({ draft: 'alpha', phase: 'searching', query: 'alpha' });
      expect(screen.getByRole('button', { name: 'Search' })).toBeDisabled();
      expect(screen.getByRole('textbox', { name: 'Search folders' })).toBeEnabled();
      unmount();

      const ended = renderSearch({ draft: 'alpha' }, { phase: 'ended' });
      expect(screen.getByRole('textbox', { name: 'Search folders' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Search' })).toBeDisabled();
      ended.unmount();

      renderSearch({ draft: 'alpha' }, { listing: null });
      expect(screen.getByRole('textbox', { name: 'Search folders' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Search' })).toBeDisabled();
    });

    it('renders the search row second in the toolbar and pins the search, scope and row classes', () => {
      const { container } = renderSearch({
        draft: 'alpha',
        query: 'alpha',
        phase: 'ready',
        rootPath: '/srv/app',
        results: [makeSearchResult()],
      });

      const searchRow = container.querySelector('[data-slot="remote-folder-browser-search"]');
      expect(searchRow).not.toBeNull();
      expect(searchRow?.parentElement).toContainElement(
        screen.getByRole('textbox', { name: 'Filter folders' })
      );
      expect(searchRow).toHaveClass('border-t', 'border-chatroom-border', 'px-2', 'py-2');

      const input = screen.getByRole('textbox', { name: 'Search folders' });
      expect(input).toHaveClass(
        'h-10',
        'w-full',
        'min-w-0',
        'border',
        'border-chatroom-border',
        'bg-chatroom-bg-tertiary',
        'pl-7',
        'pr-2',
        'text-xs',
        'font-mono',
        'text-chatroom-text-primary',
        'placeholder:text-chatroom-text-muted',
        'sm:h-8'
      );
      expect(screen.getByRole('button', { name: 'Search' })).toHaveClass('h-10', 'sm:h-8');

      const scope = container.querySelector('[data-slot="remote-folder-browser-search-scope"]');
      expect(scope).toHaveClass(
        'border-b',
        'border-chatroom-border',
        'bg-chatroom-bg-tertiary',
        'px-2',
        'py-1.5'
      );
      const clear = within(scope as HTMLElement).getByRole('button', { name: 'Clear search' });
      expect(clear).toHaveClass('h-8', 'sm:h-7');

      const row = screen.getByRole('button', { name: /^alpha/ });
      expect(row).toHaveClass('min-h-[4.25rem]', 'items-start', 'py-2', 'sm:min-h-[3.5rem]');
      expect(within(row).getByText('alpha')).toHaveClass('text-[13px]');
      expect(within(row).getByText('/srv/projects')).toHaveClass('text-[11px]');
      expect(within(row).getByText('Created Nov 3, 2026').parentElement).toHaveClass(
        'text-[10px]',
        'gap-3',
        'sm:gap-2'
      );
    });

    it('searching a new query keeps the previous listing dimmed with the progress bar', () => {
      const { container } = renderSearch({
        draft: 'alpha',
        query: 'alpha',
        phase: 'searching',
        rootPath: '/srv/app',
      });

      expect(screen.getByText('Searching /srv/app for “alpha”…')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'alpha' })).toBeInTheDocument();
      expect(screen.getByTestId('remote-folder-browser-progress')).toBeInTheDocument();
      expect(container.querySelector('[data-slot="remote-folder-browser-body"]')).toHaveClass(
        'opacity-60'
      );
      expect(container.querySelector('[data-slot="remote-folder-browser"]')).toHaveAttribute(
        'aria-busy',
        'true'
      );
      expect(screen.getByRole('button', { name: 'Select' })).toBeEnabled();
      expect(screen.getByText('Folder: /srv/app')).toBeInTheDocument();
    });

    it('searching an unchanged query keeps the result rows on screen', () => {
      const { container } = renderSearch({
        draft: 'alpha',
        query: 'alpha',
        phase: 'searching',
        rootPath: '/srv/app',
        results: [makeSearchResult()],
      });

      expect(screen.getByText('Searching /srv/app for “alpha”…')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /^alpha/ })).toBeInTheDocument();
      expect(screen.getByTestId('remote-folder-browser-progress')).toBeInTheDocument();
      expect(screen.getByRole('list', { name: 'Folder matches for alpha' })).toHaveAttribute(
        'aria-busy',
        'true'
      );
      expect(container.querySelector('[data-slot="remote-folder-browser-body"]')).toHaveClass(
        'opacity-60'
      );
      expect(screen.getByRole('button', { name: 'Select' })).toBeEnabled();
    });

    it('ready results show the name, parent path, both times, and Created unavailable', () => {
      renderSearch({
        draft: 'alpha',
        query: 'alpha',
        phase: 'ready',
        rootPath: '/srv/app',
        results: [
          makeSearchResult(),
          makeSearchResult({
            name: 'beta',
            path: '/srv/app/beta',
            parentPath: null,
            createdAt: null,
            modifiedAt: JAN_2_2027,
          }),
        ],
      });

      expect(screen.getByText('“alpha” in /srv/app')).toBeInTheDocument();
      const list = screen.getByRole('list', { name: 'Folder matches for alpha' });
      const alpha = within(list).getByRole('button', { name: /^alpha/ });
      expect(alpha).toHaveAttribute('data-path', '/srv/app/alpha');
      expect(alpha).toHaveAttribute('title', '/srv/app/alpha');
      expect(alpha).toHaveTextContent('/srv/projects');
      expect(alpha).toHaveTextContent('Created Nov 3, 2026');
      expect(alpha).toHaveTextContent('Modified Dec 18, 2026');
      const beta = within(list).getByRole('button', { name: /^beta/ });
      expect(beta).toHaveTextContent('/');
      expect(beta).toHaveTextContent('Created unavailable');
      expect(beta).toHaveTextContent('Modified Jan 2, 2027');
      expect(screen.queryByTestId('remote-folder-browser-progress')).not.toBeInTheDocument();
      expect(screen.queryByText(/The search stopped at its limit/)).not.toBeInTheDocument();
      expect(screen.queryByText(/Showing the top 10 matches/)).not.toBeInTheDocument();
      expect(document.querySelector('[aria-live="polite"]')).toHaveTextContent(
        '2 matches for alpha in /srv/app'
      );
    });

    it('renders exactly the 10 backend results in order and announces the count', () => {
      const results = Array.from({ length: 10 }, (_, index) =>
        makeSearchResult({
          name: `folder-${index + 1}`,
          path: `/srv/app/folder-${index + 1}`,
        })
      );
      renderSearch({
        draft: 'folder',
        query: 'folder',
        phase: 'ready',
        rootPath: '/srv/app',
        results,
      });

      const list = screen.getByRole('list', { name: 'Folder matches for folder' });
      const rows = within(list).getAllByRole('button');
      expect(rows).toHaveLength(10);
      expect(rows.map((row) => row.getAttribute('data-path'))).toEqual(
        results.map((result) => result.path)
      );
      expect(document.querySelector('[aria-live="polite"]')).toHaveTextContent(
        '10 matches for folder in /srv/app'
      );
    });

    it('zero results show the no-matches body and its Clear search button', async () => {
      const user = userEvent.setup();
      const { browser } = renderSearch({
        draft: 'zeta',
        query: 'zeta',
        phase: 'ready',
        rootPath: '/srv/app',
        results: [],
      });

      const title = screen.getByText('No folders match “zeta”.');
      expect(screen.getByText('Searched /srv/app and its subfolders.')).toBeInTheDocument();
      const body = title.closest('[data-slot="remote-folder-browser-body"]') as HTMLElement;
      await user.click(within(body).getByRole('button', { name: 'Clear search' }));
      expect(browser.clearSearch).toHaveBeenCalledTimes(1);
    });

    it('an error without results shows the search error body and Try again calls retrySearch', async () => {
      const user = userEvent.setup();
      const { browser } = renderSearch({
        draft: 'alpha',
        query: 'alpha',
        phase: 'error',
        rootPath: '/srv/app',
        error: { code: 'READ_FAILED', message: 'denied', path: '/srv/app' },
      });

      expect(
        screen.getByText('The search in /srv/app failed. Try again or clear search.')
      ).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Try again' }));
      expect(browser.retrySearch).toHaveBeenCalledTimes(1);
    });

    it('an unsupported-platform error shows the machine message', () => {
      renderSearch({
        draft: 'alpha',
        query: 'alpha',
        phase: 'error',
        rootPath: '/srv/app',
        error: { code: 'UNSUPPORTED_PLATFORM', message: 'win', path: '/srv/app' },
      });

      expect(
        screen.getByText(
          'Folder search is not available on laptop-m2. Type the folder path instead.'
        )
      ).toBeInTheDocument();
    });

    it('an error with results keeps the rows and adds an alert notice with Retry', async () => {
      const user = userEvent.setup();
      const { browser } = renderSearch({
        draft: 'alpha',
        query: 'alpha',
        phase: 'error',
        rootPath: '/srv/app',
        results: [makeSearchResult()],
        error: { code: 'TIMEOUT', message: 'slow', path: '/srv/app' },
      });

      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent(
        'Searching /srv/app took too long. Try again or search a smaller folder.'
      );
      expect(screen.getByRole('button', { name: /^alpha/ })).toBeInTheDocument();
      await user.click(within(alert).getByRole('button', { name: 'Retry' }));
      expect(browser.retrySearch).toHaveBeenCalledTimes(1);
    });

    it('a no-response without results shows the body and Try again calls retrySearch', async () => {
      const user = userEvent.setup();
      const { browser } = renderSearch({
        draft: 'alpha',
        query: 'alpha',
        phase: 'no-response',
        rootPath: '/srv/app',
      });

      expect(
        screen.getByText(
          'laptop-m2 did not answer within 15 seconds. Its daemon may be offline, or its CLI may be too old to search folders.'
        )
      ).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Try again' }));
      expect(browser.retrySearch).toHaveBeenCalledTimes(1);
    });

    it('a no-response with results keeps the rows and shows the out-of-date notice', async () => {
      const user = userEvent.setup();
      const { browser } = renderSearch({
        draft: 'alpha',
        query: 'alpha',
        phase: 'no-response',
        rootPath: '/srv/app',
        results: [makeSearchResult()],
      });

      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent(
        'laptop-m2 did not answer within 15 seconds. These results may be out of date.'
      );
      expect(screen.getByRole('button', { name: /^alpha/ })).toBeInTheDocument();
      await user.click(within(alert).getByRole('button', { name: 'Try again' }));
      expect(browser.retrySearch).toHaveBeenCalledTimes(1);
    });

    it('incomplete and truncated results show both warning notices', () => {
      renderSearch({
        draft: 'alpha',
        query: 'alpha',
        phase: 'ready',
        rootPath: '/srv/app',
        results: [makeSearchResult()],
        complete: false,
        truncated: true,
      });

      expect(
        screen.getByText(
          'The search stopped at its limit, so some folders may be missing. Clear search and open a subfolder to search a smaller area.'
        )
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          'Showing the top 10 matches. Type a more specific name to see other folders.'
        )
      ).toBeInTheDocument();
    });

    it('activating a result calls activateResult with its path', async () => {
      const user = userEvent.setup();
      const { browser } = renderSearch({
        draft: 'alpha',
        query: 'alpha',
        phase: 'ready',
        rootPath: '/srv/app',
        results: [makeSearchResult()],
      });

      await user.click(screen.getByRole('button', { name: /^alpha/ }));
      expect(browser.activateResult).toHaveBeenCalledWith('/srv/app/alpha');
    });

    it('focus moves to the first row after a result opens a folder', () => {
      const { rerender } = render(
        <RemoteFolderBrowser
          id="panel"
          loadingCaption={LOADING_CAPTION}
          browser={makeBrowser({
            search: makeSearch({
              draft: 'alpha',
              query: 'alpha',
              phase: 'ready',
              rootPath: '/srv/app',
              results: [makeSearchResult()],
            }),
          })}
          onExit={vi.fn()}
        />
      );

      rerender(
        <RemoteFolderBrowser
          id="panel"
          loadingCaption={LOADING_CAPTION}
          browser={makeBrowser({
            search: IDLE_SEARCH,
            listing: makeListing({
              path: '/srv/app/alpha',
              parentPath: '/srv/app',
              requestedPath: '/srv/app/alpha',
              entries: [{ name: 'nested' }],
              dirCount: 1,
              fileCount: 0,
            }),
          })}
          onExit={vi.fn()}
        />
      );

      expect(screen.getByRole('button', { name: 'nested' })).toHaveFocus();
    });

    it('Clear search in the scope bar calls clearSearch', async () => {
      const user = userEvent.setup();
      const { browser, container } = renderSearch({
        draft: 'alpha',
        query: 'alpha',
        phase: 'ready',
        rootPath: '/srv/app',
        results: [makeSearchResult()],
      });

      const scope = container.querySelector(
        '[data-slot="remote-folder-browser-search-scope"]'
      ) as HTMLElement;
      await user.click(within(scope).getByRole('button', { name: 'Clear search' }));
      expect(browser.clearSearch).toHaveBeenCalledTimes(1);
    });

    it('Escape clears a non-empty filter before leaving search mode', async () => {
      const user = userEvent.setup();
      const { browser, onExit } = renderSearch(
        {
          draft: 'alpha',
          query: 'alpha',
          phase: 'ready',
          rootPath: '/srv/app',
          results: [makeSearchResult()],
        },
        { filter: 'web' }
      );

      await user.keyboard('{Escape}');
      expect(browser.setFilter).toHaveBeenCalledWith('');
      expect(browser.clearSearch).not.toHaveBeenCalled();
      expect(browser.cancel).not.toHaveBeenCalled();
      expect(onExit).not.toHaveBeenCalled();
    });

    it('Escape leaves search mode when the filter is empty', async () => {
      const user = userEvent.setup();
      const { browser, onExit } = renderSearch({
        draft: 'alpha',
        query: 'alpha',
        phase: 'ready',
        rootPath: '/srv/app',
        results: [makeSearchResult()],
      });

      await user.keyboard('{Escape}');
      expect(browser.clearSearch).toHaveBeenCalledTimes(1);
      expect(browser.setSearchDraft).not.toHaveBeenCalled();
      expect(browser.cancel).not.toHaveBeenCalled();
      expect(onExit).not.toHaveBeenCalled();
    });

    it('Escape clears a typed search draft while browsing', async () => {
      const user = userEvent.setup();
      const { browser, onExit } = renderSearch({ draft: 'alpha' });

      await user.keyboard('{Escape}');
      expect(browser.setSearchDraft).toHaveBeenCalledWith('');
      expect(browser.cancel).not.toHaveBeenCalled();
      expect(onExit).not.toHaveBeenCalled();
    });

    it('Escape cancels the browser last', async () => {
      const user = userEvent.setup();
      const { browser, onExit } = renderSearch({});

      await user.keyboard('{Escape}');
      expect(browser.cancel).toHaveBeenCalledTimes(1);
      expect(onExit).toHaveBeenCalledWith('cancel');
    });

    it('Refresh search calls retrySearch while a search is active', async () => {
      const user = userEvent.setup();
      const { browser } = renderSearch({
        draft: 'alpha',
        query: 'alpha',
        phase: 'ready',
        rootPath: '/srv/app',
        results: [makeSearchResult()],
      });

      await user.click(screen.getByRole('button', { name: 'Refresh search' }));
      expect(browser.retrySearch).toHaveBeenCalledTimes(1);
      expect(browser.retry).not.toHaveBeenCalled();
    });

    it('Show hidden stays a toggle while a search is active', async () => {
      const user = userEvent.setup();
      const { browser } = renderSearch({
        draft: 'alpha',
        query: 'alpha',
        phase: 'ready',
        rootPath: '/srv/app',
        results: [makeSearchResult()],
      });

      await user.click(screen.getByRole('button', { name: /Show hidden/ }));
      expect(browser.setShowHidden).toHaveBeenCalledWith(true);
    });

    it('starts the roving index at the first row of a new query', async () => {
      const user = userEvent.setup();
      const rows = [
        makeSearchResult({ name: 'one', path: '/srv/app/one' }),
        makeSearchResult({ name: 'two', path: '/srv/app/two' }),
      ];
      const { rerender } = render(
        <RemoteFolderBrowser
          id="panel"
          loadingCaption={LOADING_CAPTION}
          browser={makeBrowser({
            search: makeSearch({
              draft: 'o',
              query: 'o',
              phase: 'ready',
              rootPath: '/srv/app',
              results: rows,
            }),
          })}
          onExit={vi.fn()}
        />
      );

      const firstList = screen.getByRole('list', { name: 'Folder matches for o' });
      within(firstList).getByRole('button', { name: /^one/ }).focus();
      await user.keyboard('{End}');
      expect(within(firstList).getByRole('button', { name: /^two/ })).toHaveFocus();

      rerender(
        <RemoteFolderBrowser
          id="panel"
          loadingCaption={LOADING_CAPTION}
          browser={makeBrowser({
            search: makeSearch({
              draft: 'tw',
              query: 'tw',
              phase: 'ready',
              rootPath: '/srv/app',
              results: rows,
            }),
          })}
          onExit={vi.fn()}
        />
      );

      const nextRows = within(
        screen.getByRole('list', { name: 'Folder matches for tw' })
      ).getAllByRole('button');
      expect(nextRows.map((row) => row.tabIndex)).toEqual([0, -1]);
    });

    it('keeps exactly one tabbable row when a re-render shrinks the result set', async () => {
      const user = userEvent.setup();
      const rows = [
        makeSearchResult({ name: 'one', path: '/srv/app/one' }),
        makeSearchResult({ name: 'two', path: '/srv/app/two' }),
        makeSearchResult({ name: 'three', path: '/srv/app/three' }),
      ];
      const search = { draft: 'o', query: 'o', phase: 'ready' as const, rootPath: '/srv/app' };
      const { rerender } = render(
        <RemoteFolderBrowser
          id="panel"
          loadingCaption={LOADING_CAPTION}
          browser={makeBrowser({ search: makeSearch({ ...search, results: rows }) })}
          onExit={vi.fn()}
        />
      );

      const list = screen.getByRole('list', { name: 'Folder matches for o' });
      within(list).getByRole('button', { name: /^one/ }).focus();
      await user.keyboard('{End}');
      expect(within(list).getByRole('button', { name: /^three/ })).toHaveFocus();

      rerender(
        <RemoteFolderBrowser
          id="panel"
          loadingCaption={LOADING_CAPTION}
          browser={makeBrowser({
            search: makeSearch({ ...search, results: rows.slice(0, 2) }),
          })}
          onExit={vi.fn()}
        />
      );

      const shrunk = within(
        screen.getByRole('list', { name: 'Folder matches for o' })
      ).getAllByRole('button');
      expect(shrunk.map((row) => row.tabIndex)).toEqual([-1, 0]);
    });

    it('moves the roving focus across results; Alt+ArrowUp and Backspace do nothing', async () => {
      const user = userEvent.setup();
      const { browser } = renderSearch({
        draft: 'o',
        query: 'o',
        phase: 'ready',
        rootPath: '/srv/app',
        results: [
          makeSearchResult({ name: 'one', path: '/srv/app/one' }),
          makeSearchResult({ name: 'two', path: '/srv/app/two' }),
          makeSearchResult({ name: 'three', path: '/srv/app/three' }),
        ],
      });

      const list = screen.getByRole('list', { name: 'Folder matches for o' });
      within(list).getByRole('button', { name: /^one/ }).focus();
      await user.keyboard('{ArrowDown}');
      expect(within(list).getByRole('button', { name: /^two/ })).toHaveFocus();
      await user.keyboard('{End}');
      expect(within(list).getByRole('button', { name: /^three/ })).toHaveFocus();
      await user.keyboard('{Home}');
      expect(within(list).getByRole('button', { name: /^one/ })).toHaveFocus();
      await user.keyboard('{ArrowUp}');
      expect(within(list).getByRole('button', { name: /^one/ })).toHaveFocus();
      expect(
        within(list)
          .getAllByRole('button')
          .filter((button) => button.tabIndex === 0)
      ).toHaveLength(1);

      within(list).getByRole('button', { name: /^two/ }).focus();
      await user.keyboard('{Alt>}{ArrowUp}{/Alt}');
      expect(within(list).getByRole('button', { name: /^two/ })).toHaveFocus();
      await user.keyboard('{Backspace}');
      expect(within(list).getByRole('button', { name: /^two/ })).toHaveFocus();
      expect(browser.activateResult).not.toHaveBeenCalled();
    });
  });
});
