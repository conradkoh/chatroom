'use client';

import { Search } from 'lucide-react';

import { searchPlaceholder } from './remoteFolderBrowserCopy';
import { BODY_BUTTON_CLASS_NAME } from './RemoteFolderBrowserList';

import type { RemoteFolderBrowserState } from '@/hooks/useRemoteFolderBrowser';

/**
 * The search row of the toolbar block: one input and one Search button. Enter submits; the row
 * renders no `<form>`, because four call sites render the picker inside a host form.
 */
// fallow-ignore-next-line complexity
export function RemoteFolderBrowserSearch({ browser }: { browser: RemoteFolderBrowserState }) {
  const { search, listing } = browser;
  const unavailable = browser.phase === 'ended' || listing === null;
  const canSubmit = search.draft.trim() !== '' && !unavailable && search.phase !== 'searching';
  return (
    <div
      data-slot="remote-folder-browser-search"
      className="flex items-center gap-2 border-t border-chatroom-border px-2 py-2"
    >
      <label className="relative min-w-0 flex-1">
        <Search
          size={14}
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-chatroom-text-muted"
        />
        <input
          type="text"
          aria-label="Search folders"
          placeholder={searchPlaceholder(listing?.path ?? null)}
          maxLength={128}
          value={search.draft}
          disabled={unavailable}
          onChange={(event) => browser.setSearchDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            if (canSubmit) browser.submitSearch();
          }}
          className="h-10 w-full min-w-0 border border-chatroom-border bg-chatroom-bg-tertiary pl-7 pr-2 text-xs font-mono text-chatroom-text-primary placeholder:text-chatroom-text-muted focus:outline-none focus:border-chatroom-accent disabled:opacity-50 sm:h-8"
        />
      </label>
      <button
        type="button"
        disabled={!canSubmit}
        onClick={browser.submitSearch}
        className={`${BODY_BUTTON_CLASS_NAME} shrink-0 disabled:opacity-50`}
      >
        Search
      </button>
    </div>
  );
}
