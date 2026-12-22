import type { FolderBrowseSearchKind } from '@workspace/shared/domain/folder-browse';

/** A pending listing request. `path` is the browse path, or null for the daemon's home directory. */
export interface PendingListingRow {
  request: 'listing';
  browseId: string;
  navSeq: number;
  path: string | null;
  showHidden: boolean;
  filter: string | null;
}

/** A pending search request. `path` is the search root. */
export interface PendingSearchRow {
  request: 'search';
  browseId: string;
  navSeq: number;
  path: string;
  showHidden: boolean;
  query: string;
  kind: FolderBrowseSearchKind;
}

/** One pending row. `request` selects the field set and the local action to run. */
export type PendingFolderBrowse = PendingListingRow | PendingSearchRow;
