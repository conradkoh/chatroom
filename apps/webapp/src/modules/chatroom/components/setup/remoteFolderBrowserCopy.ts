/**
 * Pure view derivations and exact copy for the remote folder browser.
 *
 * No React and no Convex here: every function takes `RemoteFolderBrowserState` (or plain values)
 * and returns strings or models, so the wording and the precedence rules are unit-tested without
 * a DOM. The components in this folder only lay these results out.
 */
import {
  FOLDER_BROWSE_MAX_SEARCH_RESULTS,
  FOLDER_BROWSE_NO_RESPONSE_MS,
} from '@workspace/shared/domain/folder-browse';

import type {
  RemoteFolderBrowserErrorCode,
  RemoteFolderBrowserState,
  RemoteFolderSearchState,
} from '@/hooks/useRemoteFolderBrowser';

export type BrowserBodyKind =
  | 'loading'
  | 'list'
  | 'error'
  | 'no-response'
  | 'ended'
  | 'search-results'
  | 'search-empty'
  | 'search-error'
  | 'search-no-response';
export type NoticeTone = 'error' | 'warning' | 'info';

/** One breadcrumb. The collapsed marker is `{ label: '…', path: '' }` and is not interactive. */
export interface BreadcrumbSegment {
  label: string;
  path: string;
}

export interface NoticeModel {
  tone: NoticeTone;
  message: string;
  action: 'retry' | 'retry-search' | null;
  actionLabel: string | null;
}

/** Seconds the UI waits before it reports `no-response`. Derived, so the copy cannot drift. */
export const NO_RESPONSE_SECONDS = FOLDER_BROWSE_NO_RESPONSE_MS / 1000;

/** Breadcrumbs longer than this collapse their middle into an ellipsis. */
const MAX_VISIBLE_CRUMBS = 4;

/** `1 folder` / `2 folders`. */
function countLabel(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Root plus one crumb per segment; past four crumbs the middle collapses to `…`. */
export function breadcrumbSegments(path: string): BreadcrumbSegment[] {
  const names = path === '/' ? [] : path.split('/').filter((segment) => segment.length > 0);
  const root: BreadcrumbSegment = { label: '/', path: '/' };
  const named = names.map((name, index) => ({
    label: name,
    path: `/${names.slice(0, index + 1).join('/')}`,
  }));
  const segments = [root, ...named];
  if (segments.length <= MAX_VISIBLE_CRUMBS) return segments;
  return [root, { label: '…', path: '' }, ...named.slice(-2)];
}

/** Which body the panel renders. Ended first, then search mode, then the browse rules. */
// fallow-ignore-next-line complexity
export function bodyKindOf(browser: RemoteFolderBrowserState): BrowserBodyKind {
  if (browser.phase === 'ended') return 'ended';
  const { search } = browser;
  if (search.phase !== 'idle') {
    const hasResults = search.results.length > 0;
    if (search.phase === 'error') return hasResults ? 'search-results' : 'search-error';
    if (search.phase === 'no-response') {
      return hasResults ? 'search-results' : 'search-no-response';
    }
    if (search.phase === 'searching') {
      if (hasResults) return 'search-results';
      return browser.listing ? 'list' : 'loading';
    }
    return hasResults ? 'search-results' : 'search-empty';
  }
  if (browser.phase === 'error') return browser.listing ? 'list' : 'error';
  if (browser.phase === 'no-response') return browser.listing ? 'list' : 'no-response';
  if (browser.phase === 'opening' || browser.phase === 'loading') return 'loading';
  return browser.listing ? 'list' : 'loading';
}

const RESULT_DATE_FORMAT: Intl.DateTimeFormatOptions = {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
};

/** 'Search in /srv/app'. The placeholder names the root that will be searched. */
export function searchPlaceholder(rootPath: string | null): string {
  return `Search in ${rootPath ?? '/'}`;
}

/** The scope bar line. Idle returns '', so the bar renders only with a query. */
export function searchScopeLabel(search: RemoteFolderSearchState): string {
  const root = search.rootPath ?? '/';
  if (search.phase === 'searching') return `Searching ${root} for “${search.query}”…`;
  if (search.phase === 'idle') return '';
  return `“${search.query}” in ${root}`;
}

/** Title and body of the no-matches state. */
export function searchEmptyCopy(search: RemoteFolderSearchState): { title: string; body: string } {
  return {
    title: `No folders match “${search.query}”.`,
    body: `Searched ${search.rootPath ?? '/'} and its subfolders.`,
  };
}

/** The message for a failed search. Never mentions the folder list. */
// fallow-ignore-next-line complexity
export function searchErrorCopy(
  error: { code: RemoteFolderBrowserErrorCode; path: string } | null,
  machineName: string,
  rootPath: string | null
): string {
  const root = rootPath ?? '/';
  switch (error?.code) {
    case 'PERMISSION_DENIED':
      return `Permission denied for ${root}. Clear search and open a folder you can read.`;
    case 'TIMEOUT':
      return `Searching ${root} took too long. Try again or search a smaller folder.`;
    case 'UNSUPPORTED_PLATFORM':
      return `Folder search is not available on ${machineName}. Type the folder path instead.`;
    default:
      return `The search in ${root} failed. Try again or clear search.`;
  }
}

export function searchNoResponseCopy(machineName: string): string {
  return `${machineName} did not answer within ${NO_RESPONSE_SECONDS} seconds. Its daemon may be offline, or its CLI may be too old to search folders.`;
}

/** 'Nov 3, 2026'. */
// fallow-ignore-next-line unused-export
export function resultTimeLabel(epochMs: number): string {
  return new Date(epochMs).toLocaleDateString('en-US', RESULT_DATE_FORMAT);
}

/** 'Created Nov 3, 2026', or 'Created unavailable' when the filesystem reports no birthtime. */
export function resultCreatedLabel(createdAt: number | null): string {
  return createdAt === null ? 'Created unavailable' : `Created ${resultTimeLabel(createdAt)}`;
}

/** 'Modified Dec 18, 2026'. `modifiedAt` is always present. */
export function resultModifiedLabel(modifiedAt: number): string {
  return `Modified ${resultTimeLabel(modifiedAt)}`;
}

/** '1 match' / '3 matches'. Used by the live region. */
// fallow-ignore-next-line unused-export
export function searchCountLabel(count: number): string {
  return `${count} ${count === 1 ? 'match' : 'matches'}`;
}

/**
 * Why Select is disabled, or null when it is enabled. The first matching rule wins:
 * ended, then no listing, then no-response with a listing (before isNavigating, which is also
 * true there), then navigating, then the root and non-selectable folder rules.
 */
// fallow-ignore-next-line complexity
export function selectDisabledReason(
  browser: RemoteFolderBrowserState,
  machineName: string
): string | null {
  const { phase, listing, isNavigating } = browser;
  if (phase === 'ended') return 'This session ended. Reopen to choose a folder.';
  if (listing === null) {
    if (phase === 'no-response') return `No response from ${machineName}. Try again.`;
    if (phase === 'error') return 'This folder could not be read. Try again or type a path.';
    return 'Loading folders…';
  }
  if (phase === 'no-response')
    return `No response from ${machineName}. Try again to choose a folder.`;
  if (isNavigating) return `Loading ${listing.path}…`;
  if (!listing.selectable && listing.path === '/') {
    return "The root folder can't be a workspace. Open a folder inside it.";
  }
  if (!listing.selectable) {
    return "This folder can't be used as a workspace. Open a subfolder or choose another folder.";
  }
  return null;
}

/** The message for a browse failure, naming the folder where there is one to name. */
// fallow-ignore-next-line complexity
export function errorCopy(
  error: { code: RemoteFolderBrowserErrorCode; path: string },
  machineName: string
): string {
  switch (error.code) {
    case 'PERMISSION_DENIED':
      return `Permission denied for ${error.path}. Choose another folder.`;
    case 'TIMEOUT':
      return `Reading ${error.path} took too long. Try again.`;
    case 'UNSUPPORTED_PLATFORM':
      return `Folder browsing is not available on ${machineName}. Type the folder path instead.`;
    case 'INVALID_PATH':
      return "That path isn't valid. Use an absolute path without '..'.";
    case 'READ_FAILED':
      return `Could not read ${error.path}. Try again or choose another folder.`;
  }
}

/** Label of the hidden-items toggle. The count is shown only while hidden items are hidden. */
export function hiddenToggleLabel(showHidden: boolean, hiddenCount: number): string {
  if (showHidden) return 'Hide hidden';
  if (hiddenCount > 0) return `Show hidden · ${hiddenCount}`;
  return 'Show hidden';
}

/** Folder and file counts for the toolbar. Files are hidden below `sm` by the caller. */
export function countsLabel(
  dirCount: number,
  fileCount: number
): { folders: string; files: string } {
  return {
    folders: countLabel(dirCount, 'folder', 'folders'),
    files: countLabel(fileCount, 'file', 'files'),
  };
}

/** Copy for an empty list: a title, an optional body, and at most one action. */
export interface EmptyCopy {
  title: string;
  body?: string;
  action: 'clear-filter' | 'show-hidden' | null;
}

/**
 * Copy for an empty list, or null when rows exist. The variants are checked in order:
 * A (a filter matches nothing), B (an empty folder), C (only hidden items, still hidden),
 * D (files but no subfolders).
 */
// fallow-ignore-next-line complexity
export function emptyCopy(args: {
  dirCount: number;
  fileCount: number;
  hiddenCount: number;
  filter: string;
  showHidden: boolean;
}): EmptyCopy | null {
  if (args.filter !== '' && args.dirCount === 0) {
    return { title: `No folders match “${args.filter}”.`, action: 'clear-filter' };
  }
  if (args.dirCount === 0 && args.fileCount === 0 && args.hiddenCount === 0) {
    return {
      title: 'No subfolders here.',
      body: 'Select this folder, or go up one level.',
      action: null,
    };
  }
  if (args.dirCount === 0 && args.hiddenCount > 0 && !args.showHidden) {
    return {
      title: `No visible subfolders. ${args.hiddenCount} hidden items.`,
      action: 'show-hidden',
    };
  }
  if (args.dirCount === 0 && args.fileCount > 0) {
    return { title: `No subfolders. This folder has ${args.fileCount} files.`, action: null };
  }
  return null;
}

/**
 * Inline notices, in display order: error, no-response, fellBack, incomplete scan, truncation.
 * Nothing is shown for an ended session, because the ended body and its Reopen replace it.
 */
// fallow-ignore-next-line complexity
export function noticeCopy(browser: RemoteFolderBrowserState): NoticeModel[] {
  const kind = bodyKindOf(browser);
  if (kind === 'ended') return [];
  const machine = browser.machineDisplayName ?? 'machine';
  const { search } = browser;
  const notices: NoticeModel[] = [];
  if (kind === 'list' && browser.error) {
    notices.push({
      tone: 'error',
      message: errorCopy(browser.error, machine),
      action: 'retry',
      actionLabel: 'Retry',
    });
  }
  if (kind === 'list' && browser.phase === 'no-response') {
    notices.push({
      tone: 'error',
      message: `${machine} did not answer within ${NO_RESPONSE_SECONDS} seconds. The folder list may be out of date.`,
      action: 'retry',
      actionLabel: 'Try again',
    });
  }
  const listing = browser.listing;
  if (listing?.fellBack && listing.requestedPath !== null) {
    notices.push({
      tone: 'info',
      message: `${listing.requestedPath} does not exist. Showing ${listing.path}, the nearest folder that does.`,
      action: null,
      actionLabel: null,
    });
  }
  if (listing?.complete === false) {
    notices.push({
      tone: 'warning',
      message:
        'The scan stopped early, so some folders may be missing. Filter only searches folders already scanned; type a full path to open one directly.',
      action: null,
      actionLabel: null,
    });
  }
  if (listing?.truncated) {
    notices.push({
      tone: 'warning',
      message: `Showing the first ${listing.entries.length} of ${listing.dirCount} folders. Type in Filter to narrow the list.`,
      action: null,
      actionLabel: null,
    });
  }
  if (kind === 'search-results' && search.phase === 'error') {
    notices.push({
      tone: 'error',
      message: searchErrorCopy(search.error, machine, search.rootPath),
      action: 'retry-search',
      actionLabel: 'Retry',
    });
  }
  if (kind === 'search-results' && search.phase === 'no-response') {
    notices.push({
      tone: 'error',
      message: `${machine} did not answer within ${NO_RESPONSE_SECONDS} seconds. These results may be out of date.`,
      action: 'retry-search',
      actionLabel: 'Try again',
    });
  }
  if (search.phase === 'ready' && search.complete === false) {
    notices.push({
      tone: 'warning',
      message:
        'The search stopped at its limit, so some folders may be missing. Clear search and open a subfolder to search a smaller area.',
      action: null,
      actionLabel: null,
    });
  }
  if (search.phase === 'ready' && search.truncated) {
    notices.push({
      tone: 'warning',
      message: `Showing the top ${FOLDER_BROWSE_MAX_SEARCH_RESULTS} matches. Type a more specific name to see other folders.`,
      action: null,
      actionLabel: null,
    });
  }
  return notices;
}

/** Text for the polite live region: announces navigation and the shown folder, never the body. */
// fallow-ignore-next-line complexity
export function liveRegionText(browser: RemoteFolderBrowserState): string {
  const { listing, search } = browser;
  if (search.phase !== 'idle') {
    const root = search.rootPath ?? '/';
    if (search.phase === 'searching') return `Searching ${root} for ${search.query}`;
    if (search.phase === 'error') return `Search failed for ${search.query} in ${root}`;
    if (search.phase === 'no-response') return `No response for ${search.query} in ${root}`;
    const count = search.results.length;
    return count > 0
      ? `${searchCountLabel(count)} for ${search.query} in ${root}`
      : `No matches for ${search.query} in ${root}`;
  }
  if (!listing) return '';
  const kind = bodyKindOf(browser);
  if (kind === 'ended') return '';
  if (browser.isNavigating) return `Loading ${listing.path}`;
  if (kind === 'list') {
    return `Showing ${listing.path}, ${countLabel(listing.dirCount, 'folder', 'folders')}`;
  }
  return '';
}
