# Feature: Remote Folder Browsing

**Status:** Implemented end to end; the native folder picker is retired.
**Last Updated:** 2026-12-18

---

## Why

The Browse button must work when the web UI runs on a different machine than the daemon. The native
dialog (`daemon.pickFolder` + `osascript`/`PowerShell`/`zenity`) opens on the daemon's screen and
blocks the daemon event loop, so it is retired. Typed absolute paths keep working.

## Surfaces

New-chatroom existing folder, clone target folder, setup wizard, switch-workspace choose step, and
the machines page add-project-root field. All five share one folder field and one picker hook.

## Session lifecycle

One `chatroom_folderBrowseSessions` row per pick, one replaceable
`chatroom_folderBrowseListings` row, and one replaceable `chatroom_folderBrowseSearches` row.
States are `pending | ready | error`. `open` creates the session (`navSeq: 1`, pending). `navigate`
advances `navSeq` in place and returns the session to pending. `search` stores the search request
on the session row, advances `navSeq` in place, and returns the session to pending; `navigate`
clears the search request and `search` supersedes a pending navigation. The daemon applies only the
matching `navSeq`, so the latest request wins and stale/duplicate/expired reports change nothing.
`close` (select or cancel) deletes all three rows. The selected path is never stored server-side.

## API

| Function          | Args                                                                       | Returns                                                           | Errors                                                                                                |
| ----------------- | -------------------------------------------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `open`            | `machineId`, `path?`                                                       | `{ browseId }`                                                    | `NOT_AUTHENTICATED`, `MACHINE_NOT_FOUND`, `NOT_AUTHORIZED_MACHINE`, `FOLDER_BROWSE_INVALID_PATH`      |
| `navigate`        | `browseId`, `path` (string or null = home), `showHidden`, `filter?`        | `{ navSeq }`                                                      | `NOT_AUTHENTICATED`, `FOLDER_BROWSE_NOT_FOUND`, `FOLDER_BROWSE_EXPIRED`, `FOLDER_BROWSE_INVALID_PATH` |
| `search`          | `browseId`, `query`, `rootPath`, `showHidden`, `kind`                      | `{ navSeq }`                                                      | `NOT_AUTHENTICATED`, `FOLDER_BROWSE_NOT_FOUND`, `FOLDER_BROWSE_EXPIRED`, `FOLDER_BROWSE_INVALID_PATH` |
| `close`           | `browseId`                                                                 | `{ closed }`                                                      | `NOT_AUTHENTICATED`                                                                                   |
| `get`             | `browseId`                                                                 | header view (includes `request: 'listing' \| 'search'`) or `null` | —                                                                                                     |
| `getListing`      | `browseId`                                                                 | listing view or `null`                                            | —                                                                                                     |
| `getSearchResult` | `browseId`                                                                 | search result view or `null`                                      | —                                                                                                     |
| `daemonPending`   | `machineId`                                                                | pending rows for the caller (max 20, unexpired)                   | — (empty when unauthorized)                                                                           |
| `reportListing`   | `machineId`, `browseId`, `navSeq`, `result` (`listing`, `search`, `error`) | `applied / stale / duplicate / expired / not_found`               | `NOT_AUTHENTICATED`, `MACHINE_NOT_FOUND`, `NOT_AUTHORIZED_MACHINE`, `FOLDER_BROWSE_INVALID_LISTING`   |

`reportListing` checks run in this order: `not_found` (missing, or owned by another user), machine
mismatch (throw), `expired`, `stale`, `duplicate`, result kind against the pending request kind
(`FOLDER_BROWSE_INVALID_LISTING`), listing or search validation, then the write.

Each `daemonPending` row has `browseId`, `navSeq`, `request`, `path`, `showHidden`, `filter`,
`query`, and `kind`. A listing row has `request: 'listing'`, `path` = requested path (null = home),
`query: null`, and `kind: null`. A search row has `request: 'search'`, `path` = search root,
`filter: null`, `query`, and `kind`.

## Listing contract and caps

One directory per response, directories only: `{ name, symlink?: true }`, sorted case-insensitively
with numeric ordering. Browse listings never list files; files are counts only (`fileCount`), never
names or contents. Search returns file names only to `kind: 'file'` callers (see below).
`dirCount` is the number of matching directories found, `truncated = entries.length < dirCount`,
`complete: false` means the daemon hit its scan or time budget.

| Limit                            | Value                                    |
| -------------------------------- | ---------------------------------------- |
| Entries per listing              | 500 (`FOLDER_BROWSE_MAX_ENTRIES`)        |
| Name length                      | 255 characters                           |
| Name bytes per listing           | 64 KiB (`FOLDER_BROWSE_MAX_NAME_BYTES`)  |
| Path length                      | 1024 characters                          |
| Filter length                    | 128 characters                           |
| Search results per response      | 10 (`FOLDER_BROWSE_MAX_SEARCH_RESULTS`)  |
| Error message                    | 500 characters                           |
| Live sessions per user + machine | 3                                        |
| Daemon pending rows              | 20                                       |
| Idle TTL                         | 10 minutes (`FOLDER_BROWSE_IDLE_TTL_MS`) |

## Search contract

`search` asks the daemon to search the subtree of `rootPath`: the folder currently shown in the
picker, or the daemon user's home when the picker opened without a path. No folder tree is synced
and no index is stored.

- Request fields: `query` (trimmed, 1..128 characters), `rootPath` (normalized absolute POSIX
  path), `showHidden`, and `kind` (`folder` or `file`, required). A missing or unknown `kind` fails
  Convex argument validation. An empty or over-long query, or an invalid `rootPath`, throws
  `FOLDER_BROWSE_INVALID_PATH`. An identical pending search is a no-op with no TTL refresh.
- `searchBrowseEntries` (daemon) runs a breadth-first walk from the root to relative depth 6, at
  most 20,000 directories, a 3-second soft budget, a 10-second hard timeout, and a yield every 200
  directories. It skips `SKIP_DIR_NAMES` directories (never matched, never descended), skips
  dot-named entries unless `showHidden`, and never follows or returns symbolic links. The root
  itself is not filtered by the skip list or the dot-name rule. It skips entries whose metadata
  cannot be read, names the backend rejects, and paths over 1024 characters.
- Results contain only entries of the requested `kind`. Each result has `name`, absolute `path`,
  `parentPath` (the parent directory of `path`, never `null` in a report), `kind`, `createdAt`
  (null when the filesystem reports no creation time), and `modifiedAt` in epoch milliseconds.
- Ranking is deterministic: exact case-insensitive name, then name prefix, then name substring.
  Within one tier, shallower relative depth wins, then natural case-insensitive name order, then
  full path. The response has at most 10 results; `truncated` is true when more matched.
- `complete: false` means the walk stopped at the depth, directory, or time bound and the results
  are partial. The 10-second hard timeout returns `TIMEOUT`. An unreadable subdirectory is skipped
  without failing the search; an unreadable root returns `PERMISSION_DENIED`; a missing or
  non-directory root returns `READ_FAILED` with no ancestor fallback. Windows returns
  `UNSUPPORTED_PLATFORM`.
- `reportListing` with `{ kind: 'search', results, complete, truncated }` stores one search row
  (`seq`, `query`, `rootPath`, `kind` from the session row; `requestedAt` = now) and marks the
  session `ready`. More than 10 results, an invalid entry, an entry `kind` that differs from the
  pending `kind`, or a result kind that does not match the pending request kind throws
  `FOLDER_BROWSE_INVALID_LISTING` and writes nothing.
- `getSearchResult` reads only the search row, so a new `search` never invalidates it. The previous
  result stays readable while a new search is pending and after an error report; the error lives on
  the session row (`get.error`).
- An old CLI that does not support search treats the search row as a listing request and reports a
  listing. `reportListing` rejects it, so the session stays pending and the UI reaches the
  15-second no-response state. No directory listing is ever shown as search results.

## Hidden entries, symlinks, filter

Hidden (dot-named) entries are skipped unless `showHidden` and are counted in `hiddenCount`.
Symlinked directories are listed with `symlink: true` and can be followed in browse; one level per
request, so loops cannot occur. Search does not follow or return symbolic links. A case-insensitive
`filter` substring is applied daemon-side before the cap, which replaces pagination for huge
directories; search uses its own `query` and ignores `filter`.

## Paths

`normalizeBrowsePath` (shared) trims, requires a leading `/`, and caps at 1024 characters. It rejects
any C0 control character or DEL (including `\0`, `\t`, `\r`, `\n`, ESC and `\x7f`) and any `..`
segment. It collapses repeated `/`, drops `.`, and strips a trailing `/` except at root. `/` is
browsable. Daemon-side, a directory whose name contains a control character or `/` is never listed.
It is counted with the files, so a report never violates the backend's entry-name rule. The
normalizer deliberately does not apply the working-directory shell blocklist, so names such as
`My (old) #2` can be browsed. Whether a folder may be _selected_ is
`listing.selectable`, computed by the backend with `normalizeWorkingDir`, which rejects `/` and the
shell blocklist. Paths are POSIX only; a Windows daemon reports `UNSUPPORTED_PLATFORM`.

## Security boundary

Owner plus machine only: `userId` is the opener and `machineId` must be owned by the caller
(`getOwnedMachine`). `daemonPending` serves only rows that the daemon session's user owns, on a
machine that user owns, and only while they are unexpired. There is
no containment root — the owner may browse any absolute directory the daemon's OS user can read.
That is no broader than what that owner's agents already execute on the machine. Exposure is
directory names for browse listings, plus search names, paths, and timestamps; a transport caller
that passes `kind: 'file'` receives file names with the same metadata. File contents are never
read or exposed. Access is only on explicit request, and rows are deleted at session end.

## Expiry and cleanup

`expiresAt` is 10 minutes after `open`, `navigate`, and `search`. `close` deletes the session with
its listing and search rows. The `folderBrowse.cleanupExpiredFolderBrowseSessions` cron runs every
5 minutes. It deletes 100 sessions per run with their listings and search rows, and reschedules
itself when the batch is full. So an abandoned session is gone in about 15 minutes. Machine
deletion purges all three tables.

## Failure outcomes

| Case                          | Behavior                                                                                 |
| ----------------------------- | ---------------------------------------------------------------------------------------- |
| Machine offline               | Browse is disabled at the call sites by `isMachineConnected`                             |
| Daemon dies mid-session       | Row stays `pending`; the UI shows `no-response` after 15 s with Retry                    |
| Old CLI without the fulfiller | Same `no-response` state                                                                 |
| Old CLI without search        | Reports a listing; `reportListing` rejects it and the UI reaches `no-response`           |
| Daemon restart                | The subscription re-delivers pending rows; no daemon state to recover                    |
| Expired session               | Mutations throw `FOLDER_BROWSE_EXPIRED`; `get` still returns the row until the cron runs |
| Stale result                  | Ignored by the `navSeq` check                                                            |
| Permission denied             | `state: error`, `PERMISSION_DENIED`; the previous listing stays visible                  |
| Path disappeared              | The daemon falls back to the nearest existing ancestor and echoes `requestedPath`        |
| Search root missing           | `READ_FAILED`; the daemon never falls back to an ancestor                                |
| Enormous directory            | Scan cap, time budget, `truncated` / `complete`, daemon-side filter                      |
| Search bound hit              | Partial results with `complete: false` or `truncated: true`; the UI shows a notice       |
| Slow or hung mount            | 10 s hard timeout gives `TIMEOUT`                                                        |
| Repeated navigation           | Identical pending navigation is a no-op; filter debounced; latest wins                   |

## Non-goals

File selection, previews, multi-select, bookmarks, Windows paths, tree push, search pagination,
query syntax, a persistent index, and per-directory subscriptions. No native dialog is opened:
`daemon.pickFolder` is a retired no-op that logs and acknowledges, and nothing in the webapp or the
daemon opens a dialog.
