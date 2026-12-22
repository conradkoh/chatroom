import type {
  FolderBrowseEntry,
  FolderBrowseErrorCode,
  FolderBrowseSearchEntry,
  FolderBrowseSearchKind,
} from '@workspace/shared/domain/folder-browse';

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

/** Input for one directory listing. `path` is null for the daemon user's home directory. */
export interface ListBrowseDirectoryInput {
  path: string | null;
  showHidden: boolean;
  filter: string | null;
}

/** Every browse failure becomes a result; the action never rejects. */
export interface BrowseErrorResult {
  kind: 'error';
  code: FolderBrowseErrorCode;
  message: string;
  path: string;
}

export type ListBrowseDirectoryResult =
  | {
      kind: 'listing';
      path: string;
      parentPath: string | null;
      entries: FolderBrowseEntry[];
      dirCount: number;
      fileCount: number;
      hiddenCount: number;
      complete: boolean;
    }
  | BrowseErrorResult;

/** Input for one bounded subtree search. `rootPath` is a normalized absolute POSIX path. */
export interface SearchBrowseEntriesInput {
  rootPath: string;
  query: string;
  showHidden: boolean;
  kind: FolderBrowseSearchKind;
}

export type SearchBrowseEntriesResult =
  | {
      kind: 'search';
      results: FolderBrowseSearchEntry[];
      complete: boolean;
      truncated: boolean;
    }
  | BrowseErrorResult;
