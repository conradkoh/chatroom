import { describe, expect, it } from 'vitest';

import {
  bodyKindOf,
  breadcrumbSegments,
  countsLabel,
  emptyCopy,
  errorCopy,
  hiddenToggleLabel,
  liveRegionText,
  noticeCopy,
  resultCreatedLabel,
  resultModifiedLabel,
  resultTimeLabel,
  searchCountLabel,
  searchEmptyCopy,
  searchErrorCopy,
  searchNoResponseCopy,
  searchPlaceholder,
  searchScopeLabel,
  selectDisabledReason,
} from './remoteFolderBrowserCopy';

import type {
  RemoteFolderBrowserListing,
  RemoteFolderBrowserState,
  RemoteFolderSearchResult,
  RemoteFolderSearchState,
} from '@/hooks/useRemoteFolderBrowser';

const noop = () => undefined;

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

const LISTING: RemoteFolderBrowserListing = {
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
};

function makeBrowser(overrides: Partial<RemoteFolderBrowserState> = {}): RemoteFolderBrowserState {
  return {
    phase: 'ready',
    machineDisplayName: 'laptop-m2',
    listing: LISTING,
    isNavigating: false,
    showHidden: false,
    filter: '',
    error: null,
    search: IDLE_SEARCH,
    navigate: noop,
    goUp: noop,
    goHome: noop,
    setShowHidden: noop,
    setFilter: noop,
    retry: noop,
    select: noop,
    cancel: noop,
    setSearchDraft: noop,
    submitSearch: noop,
    clearSearch: noop,
    retrySearch: noop,
    activateResult: noop,
    ...overrides,
  };
}

const NOV_3_2026 = new Date(2026, 10, 3, 12, 0, 0).getTime();
const DEC_18_2026 = new Date(2026, 11, 18, 12, 0, 0).getTime();
const JAN_2_2027 = new Date(2027, 0, 2, 12, 0, 0).getTime();

function makeSearch(overrides: Partial<RemoteFolderSearchState> = {}): RemoteFolderSearchState {
  return { ...IDLE_SEARCH, ...overrides };
}

function makeResult(overrides: Partial<RemoteFolderSearchResult> = {}): RemoteFolderSearchResult {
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

describe('breadcrumbSegments', () => {
  it('returns only the root for /', () => {
    expect(breadcrumbSegments('/')).toEqual([{ label: '/', path: '/' }]);
  });

  it('returns every segment when there are at most four', () => {
    expect(breadcrumbSegments('/a/b/c')).toEqual([
      { label: '/', path: '/' },
      { label: 'a', path: '/a' },
      { label: 'b', path: '/a/b' },
      { label: 'c', path: '/a/b/c' },
    ]);
  });

  it('collapses the middle into a non-interactive ellipsis past four segments', () => {
    expect(breadcrumbSegments('/a/b/c/d')).toEqual([
      { label: '/', path: '/' },
      { label: '…', path: '' },
      { label: 'c', path: '/a/b/c' },
      { label: 'd', path: '/a/b/c/d' },
    ]);
  });
});

describe('bodyKindOf', () => {
  it('renders ended for the ended phase, with or without a listing', () => {
    expect(bodyKindOf(makeBrowser({ phase: 'ended' }))).toBe('ended');
    expect(bodyKindOf(makeBrowser({ phase: 'ended', listing: null }))).toBe('ended');
  });

  it('renders the list for error only when a listing is still on screen', () => {
    expect(bodyKindOf(makeBrowser({ phase: 'error' }))).toBe('list');
    expect(bodyKindOf(makeBrowser({ phase: 'error', listing: null }))).toBe('error');
  });

  it('renders the list for no-response only when a listing is still on screen', () => {
    expect(bodyKindOf(makeBrowser({ phase: 'no-response' }))).toBe('list');
    expect(bodyKindOf(makeBrowser({ phase: 'no-response', listing: null }))).toBe('no-response');
  });

  it('renders loading while opening or loading', () => {
    expect(bodyKindOf(makeBrowser({ phase: 'opening', listing: null }))).toBe('loading');
    expect(bodyKindOf(makeBrowser({ phase: 'loading', listing: null }))).toBe('loading');
  });

  it('treats ready without a listing as loading, and ready with a listing as the list', () => {
    expect(bodyKindOf(makeBrowser({ phase: 'ready', listing: null }))).toBe('loading');
    expect(bodyKindOf(makeBrowser({ phase: 'ready' }))).toBe('list');
  });

  it('renders ended before search mode', () => {
    expect(
      bodyKindOf(
        makeBrowser({
          phase: 'ended',
          search: makeSearch({ query: 'alpha', phase: 'ready', results: [makeResult()] }),
        })
      )
    ).toBe('ended');
  });

  it('renders search results while searching only when rows exist, else the kept listing', () => {
    expect(
      bodyKindOf(makeBrowser({ search: makeSearch({ query: 'alpha', phase: 'searching' }) }))
    ).toBe('list');
    expect(
      bodyKindOf(
        makeBrowser({ listing: null, search: makeSearch({ query: 'alpha', phase: 'searching' }) })
      )
    ).toBe('loading');
    expect(
      bodyKindOf(
        makeBrowser({
          search: makeSearch({ query: 'alpha', phase: 'searching', results: [makeResult()] }),
        })
      )
    ).toBe('search-results');
  });

  it('renders ready results or the no-matches body', () => {
    expect(
      bodyKindOf(
        makeBrowser({
          search: makeSearch({ query: 'alpha', phase: 'ready', results: [makeResult()] }),
        })
      )
    ).toBe('search-results');
    expect(
      bodyKindOf(makeBrowser({ search: makeSearch({ query: 'alpha', phase: 'ready' }) }))
    ).toBe('search-empty');
  });

  it('renders an error with results as results, else as the search error body', () => {
    expect(
      bodyKindOf(
        makeBrowser({
          search: makeSearch({ query: 'alpha', phase: 'error', results: [makeResult()] }),
        })
      )
    ).toBe('search-results');
    expect(
      bodyKindOf(makeBrowser({ search: makeSearch({ query: 'alpha', phase: 'error' }) }))
    ).toBe('search-error');
  });

  it('renders a no-response with results as results, else as the search no-response body', () => {
    expect(
      bodyKindOf(
        makeBrowser({
          search: makeSearch({ query: 'alpha', phase: 'no-response', results: [makeResult()] }),
        })
      )
    ).toBe('search-results');
    expect(
      bodyKindOf(makeBrowser({ search: makeSearch({ query: 'alpha', phase: 'no-response' }) }))
    ).toBe('search-no-response');
  });
});

describe('selectDisabledReason', () => {
  it('ended beats every other state', () => {
    expect(
      selectDisabledReason(makeBrowser({ phase: 'ended', isNavigating: true }), 'laptop-m2')
    ).toBe('This session ended. Reopen to choose a folder.');
  });

  it('explains a no-response without a listing', () => {
    expect(
      selectDisabledReason(makeBrowser({ phase: 'no-response', listing: null }), 'laptop-m2')
    ).toBe('No response from laptop-m2. Try again.');
  });

  it('explains an error without a listing', () => {
    expect(selectDisabledReason(makeBrowser({ phase: 'error', listing: null }), 'laptop-m2')).toBe(
      'This folder could not be read. Try again or type a path.'
    );
  });

  it('explains loading when there is no listing yet', () => {
    expect(
      selectDisabledReason(makeBrowser({ phase: 'loading', listing: null }), 'laptop-m2')
    ).toBe('Loading folders…');
  });

  it('no-response with a listing beats isNavigating', () => {
    expect(
      selectDisabledReason(makeBrowser({ phase: 'no-response', isNavigating: true }), 'laptop-m2')
    ).toBe('No response from laptop-m2. Try again to choose a folder.');
  });

  it('explains navigation with the pending path', () => {
    expect(
      selectDisabledReason(makeBrowser({ phase: 'loading', isNavigating: true }), 'laptop-m2')
    ).toBe('Loading /srv/app…');
  });

  it('explains the root folder', () => {
    const root = { ...LISTING, path: '/', parentPath: null, selectable: false };
    expect(selectDisabledReason(makeBrowser({ listing: root }), 'laptop-m2')).toBe(
      "The root folder can't be a workspace. Open a folder inside it."
    );
  });

  it('explains a generic non-selectable folder', () => {
    const unsafe = { ...LISTING, selectable: false };
    expect(selectDisabledReason(makeBrowser({ listing: unsafe }), 'laptop-m2')).toBe(
      "This folder can't be used as a workspace. Open a subfolder or choose another folder."
    );
  });

  it('is null when the listing is selectable and idle', () => {
    expect(selectDisabledReason(makeBrowser(), 'laptop-m2')).toBeNull();
  });

  it('stays null while a search is active with a ready listing', () => {
    expect(
      selectDisabledReason(
        makeBrowser({
          search: makeSearch({ query: 'alpha', phase: 'searching' }),
        }),
        'laptop-m2'
      )
    ).toBeNull();
  });
});

describe('errorCopy', () => {
  it('has exact copy for each error code', () => {
    expect(errorCopy({ code: 'PERMISSION_DENIED', path: '/Users/me/private' }, 'laptop-m2')).toBe(
      'Permission denied for /Users/me/private. Choose another folder.'
    );
    expect(errorCopy({ code: 'TIMEOUT', path: '/srv' }, 'laptop-m2')).toBe(
      'Reading /srv took too long. Try again.'
    );
    expect(errorCopy({ code: 'UNSUPPORTED_PLATFORM', path: '/srv' }, 'laptop-m2')).toBe(
      'Folder browsing is not available on laptop-m2. Type the folder path instead.'
    );
    expect(errorCopy({ code: 'READ_FAILED', path: '/srv' }, 'laptop-m2')).toBe(
      'Could not read /srv. Try again or choose another folder.'
    );
    expect(errorCopy({ code: 'INVALID_PATH', path: 'relative/path' }, 'laptop-m2')).toBe(
      "That path isn't valid. Use an absolute path without '..'."
    );
  });
});

describe('hiddenToggleLabel', () => {
  it('shows the count of hidden items while hidden items are hidden', () => {
    expect(hiddenToggleLabel(false, 4)).toBe('Show hidden · 4');
  });

  it('shows a plain label when there are no hidden items', () => {
    expect(hiddenToggleLabel(false, 0)).toBe('Show hidden');
  });

  it('offers to hide once hidden items are shown', () => {
    expect(hiddenToggleLabel(true, 0)).toBe('Hide hidden');
  });
});

describe('countsLabel', () => {
  it('uses singular nouns for one', () => {
    expect(countsLabel(1, 1)).toEqual({ folders: '1 folder', files: '1 file' });
  });

  it('uses plural nouns otherwise', () => {
    expect(countsLabel(12, 3)).toEqual({ folders: '12 folders', files: '3 files' });
  });
});

describe('emptyCopy', () => {
  it('returns null when rows exist', () => {
    expect(
      emptyCopy({ dirCount: 2, fileCount: 0, hiddenCount: 0, filter: '', showHidden: false })
    ).toBeNull();
  });

  it('variant A: a filter that matches nothing offers Clear filter', () => {
    expect(
      emptyCopy({ dirCount: 0, fileCount: 4, hiddenCount: 0, filter: 'web', showHidden: false })
    ).toEqual({ title: 'No folders match “web”.', action: 'clear-filter' });
  });

  it('variant B: an empty folder has no subfolders and no files', () => {
    expect(
      emptyCopy({ dirCount: 0, fileCount: 0, hiddenCount: 0, filter: '', showHidden: false })
    ).toEqual({
      title: 'No subfolders here.',
      body: 'Select this folder, or go up one level.',
      action: null,
    });
  });

  it('variant C: only hidden items, while they are hidden, offers Show hidden', () => {
    expect(
      emptyCopy({ dirCount: 0, fileCount: 0, hiddenCount: 3, filter: '', showHidden: false })
    ).toEqual({ title: 'No visible subfolders. 3 hidden items.', action: 'show-hidden' });
  });

  it('variant D: files but no subfolders explains the files', () => {
    expect(
      emptyCopy({ dirCount: 0, fileCount: 5, hiddenCount: 0, filter: '', showHidden: false })
    ).toEqual({ title: 'No subfolders. This folder has 5 files.', action: null });
  });
});

describe('noticeCopy', () => {
  it('returns no notices for an ended session', () => {
    expect(
      noticeCopy(
        makeBrowser({ phase: 'ended', error: { code: 'READ_FAILED', message: 'x', path: '/srv' } })
      )
    ).toEqual([]);
  });

  it('stacks error, no-response, fellBack, complete and truncated in that order', () => {
    const browser = makeBrowser({
      phase: 'no-response',
      error: { code: 'PERMISSION_DENIED', message: 'x', path: '/Users/me/private' },
      listing: {
        ...LISTING,
        requestedPath: '/srv/missing',
        path: '/srv',
        fellBack: true,
        complete: false,
        truncated: true,
        dirCount: 900,
        entries: [{ name: 'alpha' }],
      },
    });
    expect(noticeCopy(browser)).toEqual([
      {
        tone: 'error',
        message: 'Permission denied for /Users/me/private. Choose another folder.',
        action: 'retry',
        actionLabel: 'Retry',
      },
      {
        tone: 'error',
        message: 'laptop-m2 did not answer within 15 seconds. The folder list may be out of date.',
        action: 'retry',
        actionLabel: 'Try again',
      },
      {
        tone: 'info',
        message: '/srv/missing does not exist. Showing /srv, the nearest folder that does.',
        action: null,
        actionLabel: null,
      },
      {
        tone: 'warning',
        message:
          'The scan stopped early, so some folders may be missing. Filter only searches folders already scanned; type a full path to open one directly.',
        action: null,
        actionLabel: null,
      },
      {
        tone: 'warning',
        message: 'Showing the first 1 of 900 folders. Type in Filter to narrow the list.',
        action: null,
        actionLabel: null,
      },
    ]);
  });

  it('returns no notices for a clean listing', () => {
    expect(noticeCopy(makeBrowser())).toEqual([]);
  });
});

describe('liveRegionText', () => {
  it('announces navigation with the pending path', () => {
    expect(liveRegionText(makeBrowser({ isNavigating: true }))).toBe('Loading /srv/app');
  });

  it('announces the shown folder and its folder count', () => {
    expect(liveRegionText(makeBrowser())).toBe('Showing /srv/app, 1 folder');
  });

  it('is empty while loading without a listing', () => {
    expect(liveRegionText(makeBrowser({ phase: 'loading', listing: null }))).toBe('');
  });

  it('is empty when the session ended', () => {
    expect(liveRegionText(makeBrowser({ phase: 'ended' }))).toBe('');
  });

  it('announces each search phase', () => {
    expect(
      liveRegionText(
        makeBrowser({
          search: makeSearch({ query: 'alpha', phase: 'searching', rootPath: '/srv/app' }),
        })
      )
    ).toBe('Searching /srv/app for alpha');
    expect(
      liveRegionText(
        makeBrowser({
          search: makeSearch({
            query: 'alpha',
            phase: 'ready',
            rootPath: '/srv/app',
            results: [makeResult()],
          }),
        })
      )
    ).toBe('1 match for alpha in /srv/app');
    expect(
      liveRegionText(
        makeBrowser({
          search: makeSearch({
            query: 'alpha',
            phase: 'ready',
            rootPath: '/srv/app',
            results: [makeResult(), makeResult({ path: '/srv/app/beta' })],
          }),
        })
      )
    ).toBe('2 matches for alpha in /srv/app');
    expect(
      liveRegionText(
        makeBrowser({
          search: makeSearch({ query: 'alpha', phase: 'ready', rootPath: '/srv/app' }),
        })
      )
    ).toBe('No matches for alpha in /srv/app');
    expect(
      liveRegionText(
        makeBrowser({
          search: makeSearch({ query: 'alpha', phase: 'error', rootPath: '/srv/app' }),
        })
      )
    ).toBe('Search failed for alpha in /srv/app');
    expect(
      liveRegionText(
        makeBrowser({
          search: makeSearch({ query: 'alpha', phase: 'no-response', rootPath: '/srv/app' }),
        })
      )
    ).toBe('No response for alpha in /srv/app');
  });
});

describe('search copy', () => {
  it('names the root in the placeholder', () => {
    expect(searchPlaceholder('/srv/app')).toBe('Search in /srv/app');
    expect(searchPlaceholder(null)).toBe('Search in /');
  });

  it('labels the scope bar per phase and returns empty when idle', () => {
    expect(searchScopeLabel(makeSearch())).toBe('');
    expect(
      searchScopeLabel(makeSearch({ query: 'alpha', phase: 'searching', rootPath: '/srv/app' }))
    ).toBe('Searching /srv/app for “alpha”…');
    expect(
      searchScopeLabel(makeSearch({ query: 'alpha', phase: 'ready', rootPath: '/srv/app' }))
    ).toBe('“alpha” in /srv/app');
    expect(searchScopeLabel(makeSearch({ query: 'alpha', phase: 'error', rootPath: null }))).toBe(
      '“alpha” in /'
    );
  });

  it('builds the no-matches copy naming the query and the root', () => {
    expect(searchEmptyCopy(makeSearch({ query: 'zeta', rootPath: '/srv/app' }))).toEqual({
      title: 'No folders match “zeta”.',
      body: 'Searched /srv/app and its subfolders.',
    });
    expect(searchEmptyCopy(makeSearch({ query: 'zeta', rootPath: null }))).toEqual({
      title: 'No folders match “zeta”.',
      body: 'Searched / and its subfolders.',
    });
  });

  it('has exact search error copy for each code', () => {
    expect(
      searchErrorCopy({ code: 'PERMISSION_DENIED', path: '/srv/app' }, 'laptop-m2', '/srv/app')
    ).toBe('Permission denied for /srv/app. Clear search and open a folder you can read.');
    expect(searchErrorCopy({ code: 'TIMEOUT', path: '/srv/app' }, 'laptop-m2', '/srv/app')).toBe(
      'Searching /srv/app took too long. Try again or search a smaller folder.'
    );
    expect(
      searchErrorCopy({ code: 'UNSUPPORTED_PLATFORM', path: '/srv/app' }, 'laptop-m2', '/srv/app')
    ).toBe('Folder search is not available on laptop-m2. Type the folder path instead.');
    expect(
      searchErrorCopy({ code: 'READ_FAILED', path: '/srv/app' }, 'laptop-m2', '/srv/app')
    ).toBe('The search in /srv/app failed. Try again or clear search.');
    expect(searchErrorCopy(null, 'laptop-m2', null)).toBe(
      'The search in / failed. Try again or clear search.'
    );
  });

  it('builds the search no-response copy', () => {
    expect(searchNoResponseCopy('laptop-m2')).toBe(
      'laptop-m2 did not answer within 15 seconds. Its daemon may be offline, or its CLI may be too old to search folders.'
    );
  });

  it('formats times and the Created unavailable placeholder', () => {
    expect(resultTimeLabel(NOV_3_2026)).toBe('Nov 3, 2026');
    expect(resultCreatedLabel(NOV_3_2026)).toBe('Created Nov 3, 2026');
    expect(resultCreatedLabel(null)).toBe('Created unavailable');
    expect(resultModifiedLabel(DEC_18_2026)).toBe('Modified Dec 18, 2026');
    expect(resultModifiedLabel(JAN_2_2027)).toBe('Modified Jan 2, 2027');
  });

  it('labels one match and several matches', () => {
    expect(searchCountLabel(0)).toBe('0 matches');
    expect(searchCountLabel(1)).toBe('1 match');
    expect(searchCountLabel(3)).toBe('3 matches');
  });
});

describe('search notices', () => {
  it('shows an error notice with Retry when results stay on screen', () => {
    expect(
      noticeCopy(
        makeBrowser({
          search: makeSearch({
            query: 'alpha',
            phase: 'error',
            rootPath: '/srv/app',
            results: [makeResult()],
            error: { code: 'TIMEOUT', message: 'slow', path: '/srv/app' },
          }),
        })
      )
    ).toEqual([
      {
        tone: 'error',
        message: 'Searching /srv/app took too long. Try again or search a smaller folder.',
        action: 'retry-search',
        actionLabel: 'Retry',
      },
    ]);
  });

  it('shows no search error notice when the error body replaces the results', () => {
    expect(
      noticeCopy(
        makeBrowser({
          search: makeSearch({
            query: 'alpha',
            phase: 'error',
            rootPath: '/srv/app',
            error: { code: 'READ_FAILED', message: 'x', path: '/srv/app' },
          }),
        })
      )
    ).toEqual([]);
  });

  it('shows the out-of-date notice when a no-response keeps results', () => {
    expect(
      noticeCopy(
        makeBrowser({
          search: makeSearch({
            query: 'alpha',
            phase: 'no-response',
            rootPath: '/srv/app',
            results: [makeResult()],
          }),
        })
      )
    ).toEqual([
      {
        tone: 'error',
        message: 'laptop-m2 did not answer within 15 seconds. These results may be out of date.',
        action: 'retry-search',
        actionLabel: 'Try again',
      },
    ]);
  });

  it('shows the incomplete and truncated warnings for a ready search', () => {
    expect(
      noticeCopy(
        makeBrowser({
          search: makeSearch({
            query: 'alpha',
            phase: 'ready',
            rootPath: '/srv/app',
            results: [makeResult()],
            complete: false,
            truncated: true,
          }),
        })
      )
    ).toEqual([
      {
        tone: 'warning',
        message:
          'The search stopped at its limit, so some folders may be missing. Clear search and open a subfolder to search a smaller area.',
        action: null,
        actionLabel: null,
      },
      {
        tone: 'warning',
        message: 'Showing the top 10 matches. Type a more specific name to see other folders.',
        action: null,
        actionLabel: null,
      },
    ]);
  });

  it('shows no search warnings while a search is still running', () => {
    expect(
      noticeCopy(
        makeBrowser({
          search: makeSearch({
            query: 'alpha',
            phase: 'searching',
            rootPath: '/srv/app',
            results: [makeResult()],
            complete: false,
            truncated: true,
          }),
        })
      )
    ).toEqual([]);
  });
});
