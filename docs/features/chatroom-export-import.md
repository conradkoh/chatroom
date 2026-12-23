# Feature: Chatroom export and import

**Status:** Implemented (CLI, backend, daemon and webapp)
**Last Updated:** 2026-11-27

---

## What it does

`chatroom export` writes every chatroom you own that has an active workspace on this machine to one
bundle file. `chatroom import` reads that bundle and creates **new** chatrooms owned by the
importing user. A bundle can contain several chatrooms, so you choose which ones to import.

The webapp offers the same flows: it builds the same bytes and file names as the CLI. It reads an
import file locally and never uploads it.

An export is a portable copy, not a backup. It carries conversation content and configuration,
never the source deployment's identity, credentials, binary attachments, or runtime state.

Machine backups are a separate flow. The Machines tab can list the local-stack backups that exist
on a machine and download one through an ephemeral Convex copy; see
[Machine backups](#machine-backups).

## Commands

Both commands live in `packages/cli/src/commands/chatroom-transfer/register.ts`.

### `chatroom export`

```
Usage: chatroom export [options]

Export every chatroom you own that has an active workspace on this machine into
ONE bundle JSON file. The file is plaintext and contains conversation content;
keep it private.

Options:
  --path <dir>  Directory to write to (default: .chatroom/exports/)
  -h, --help    display help for command
```

- `--path` is a directory. It defaults to `.chatroom/exports/` under the current working
  directory. The default directory receives a `.gitignore` containing `*` when it has none, so
  exports stay out of version control; an existing `.gitignore` is never replaced. `--path` writes
  no ignore file, so a custom directory is not modified.
- The bundle name is `chatroom-all-<machineId>-YYYYMMDDTHHMMSSZ.json` (UTC, no colons).
  Characters outside `[A-Za-z0-9_-]` in the machine id become `_`.
- An existing file is never overwritten: the publish hard-links the temp file into place and a
  name clash fails with `EXPORT_FILE_EXISTS`.
- A filesystem without hard links cannot publish an export without overwriting it. The export then
  fails with `EXPORT_PUBLISH_UNSUPPORTED` and leaves no temp or final file.

#### The bundle

- `export` writes every chatroom the caller owns that has an active workspace on the current
  machine. Ownership is the filter, so another user's chatroom on the same machine is never
  exported, even though its workspace row is visible to the machine.
- `export` covers the current machine only. It reads the machine's identity, so a machine without
  one fails with `EXPORT_NO_MACHINE_IDENTITY`.
- `export` writes exactly **one** bundle file, never one file per chatroom. It builds the bundle in
  memory and publishes it once, so a failed run leaves no file and no temp file.
- The bundle contains one v1 chatroom payload per chatroom, in the machine list's order (most
  recent activity first). `index` and `chatrooms` have the same order.
- A chatroom that fails is retried once. If it fails again, the whole run fails with
  `EXPORT_ALL_INCOMPLETE`, prints one `❌ [CODE] <chatroomId>: message` line per failed chatroom,
  and writes no file. A partial bundle is never published.
- `EXPORT_TOO_LARGE` is never retried. The bundle is limited to 256 MiB; a chatroom that would
  cross the remaining budget fails the whole run before publish.
- An empty list writes nothing and exits `0` with
  `No chatrooms found for machine <id> that you own.`
- A successful run prints `Exported N chatrooms from machine <id>`, the file path, the size, one
  attachment line when attachments were left out, and the plaintext warning once.
- `export` takes no `--role` and no `--machine-id`.

#### Export errors

- `EXPORT_NO_MACHINE_IDENTITY` — the export ran on a machine with no identity.
- `EXPORT_MACHINE_TOO_LARGE` — the machine has more than 1000 active workspace rows, counting
  other users' chatrooms. The list is refused rather than truncated, so no file is written.
- `EXPORT_ALL_INCOMPLETE` — at least one chatroom failed twice during the export; no file was
  written.
- `EXPORT_TOO_LARGE` — the serialized file or the bundle would exceed 256 MiB.
- `EXPORT_FILE_EXISTS` — a file with the generated name already exists.
- `EXPORT_PUBLISH_UNSUPPORTED` — the filesystem cannot hard-link the temp file into place.
- `EXPORT_CHATROOM_CHANGED` — the chatroom changed during the export; run the export again.

### `chatroom import`

```
Usage: chatroom import [options]

Import chatrooms from a machine export bundle
(chatroom-all-<machine>-<time>.json) as NEW chatrooms owned by you. Listing the
file needs no login. Importing needs a login and an owned target machine. Never
merges; importing twice creates two chatrooms. Starts no agents.

Options:
  --machine-id <id>          Machine to bind workspaces to (default: this
                             machine)
  --dry-run                  Validate and print the plan; write nothing
  --select <all|id[,id...]>  Chatrooms to import from a bundle: all, or
                             positions/source ids separated by commas. Without
                             it, a terminal prompts.
  --list                     Print the chatrooms in the file and exit. Needs no
                             login and writes nothing.
  --path <file>              Export file to import
  -h, --help                 display help for command
```

- `--path` is the export file and is required. A directory, a missing path or an unreadable file is
  refused with `IMPORT_FILE_UNREADABLE`. A file over 256 MiB is refused with
  `IMPORT_FILE_TOO_LARGE` before it is read.
- `--machine-id` is optional. It names the machine workspaces are rebound to; it defaults to the
  current machine's identity. A missing identity is `IMPORT_NO_MACHINE_IDENTITY`.
- `--dry-run` validates the file, preflights the target machine, builds the plan, prints it and
  writes nothing.
- `import` takes no `--role`.

#### Listing the file

- Listing needs no session, no network call and no machine id (D5). `--list` prints the file's
  chatrooms and exits `0` without writing anything.
- An import always prints the listing first, so the numbers and ids the prompt accepts are on
  screen.
- Each entry prints its 1-based position, name (or `Untitled chatroom`), source chatroom id, team
  structure, status, export time, message/task/backlog counts, working-directory count. It also prints any omitted attachments.
- A bundle entry whose payload fails validation is listed with
  `not importable: <CODE> — <message>` instead of refusing the whole bundle. The other entries stay
  importable. A bundle-level index checksum mismatch still refuses the whole file.
- A single-chatroom file from an older version is refused with `IMPORT_NOT_AN_EXPORT`; only machine
  export bundles can be imported.

#### Choosing chatrooms

- An import needs `--select`, or an interactive terminal. `--select all` selects every importable
  entry. `--select 1,3,<sourceChatroomId>` accepts 1-based positions and source chatroom ids,
  comma-separated.
- Without `--select` and without a terminal, the command refuses with
  `IMPORT_SELECTION_REQUIRED` instead of guessing.
- An empty answer or an empty token list prints `Nothing selected; nothing was imported.` and exits
  `0`. `--select all` with no importable entry is `IMPORT_SELECTION_INVALID`.
- An unknown or invalid token is `IMPORT_SELECTION_INVALID`, naming the token.

#### Running the import

- The session and the target machine are read **after** the selection is known. A file-level
  listing never authenticates. A write needs the importer's session and an owned target machine;
  the machine may be offline (D5, D6).
- Importing never checks who exported the file, whether the source chatroom still exists, or which
  machine exported it. Those checks would block reproduction and protect nothing the importer's own
  session does not already protect. The checksum remains an integrity check, not an auth check.
- Target refusals are kept because they would corrupt data: unknown team structure
  (`IMPORT_UNKNOWN_TEAM_STRUCTURE`), invalid working-directory format
  (`IMPORT_INVALID_WORKING_DIR`). A machine that is missing or not owned is refused
  (`IMPORT_MACHINE_NOT_FOUND`, `IMPORT_MACHINE_NOT_OWNED`).
- Selected chatrooms import one at a time, in selection order. Each import has its own
  `begin`/`applyChunk`/`finalize`/`rollback`, so one failure never rolls back an earlier success.
- A target-wide refusal (missing/not-owned machine or auth) stops the run and marks every remaining
  entry `skipped: fatal`.
- `SIGINT` and `SIGTERM` abort the chatroom in progress through its own rollback; the remaining
  entries are marked `skipped: cancelled`.
- Each imported entry prints `Imported as new chatroom <id>` followed by its plan lines. A run ends
  with `Imported X of Y selected; Failed: Z` and, when any succeeded, `new chatrooms: <ids>`. A
  successful run also prints `no agents were started`.
- `--dry-run` prints the same plan per entry and `dry run: nothing was written`; it makes no write
  call.

## Format

The format is defined once in `services/backend/src/domain/entities/chatroom-transfer-file.ts`
and shared by the CLI, the backend and the browser.

### Chatroom payload (v1, inside a bundle)

```json
{
  "formatVersion": 1,
  "kind": "chatroom-export",
  "source": { "chatroomId": "<source chatroom id>", "cliVersion": "<cli version>" },
  "exportedAt": "<ISO-8601>",
  "omitted": { "<key>": { "count": null, "reason": "<why>" } },
  "checksum": "<lowercase hex SHA-256>",
  "room": { "…": "…" },
  "workspaces": [],
  "agentConfigs": [],
  "messages": [],
  "messageQueue": [],
  "tasks": [],
  "backlog": [],
  "artifacts": [],
  "contexts": [],
  "scheduledPrompts": [],
  "savedCommands": [],
  "skillCustomizations": []
}
```

- `formatVersion` is `1`. `kind` is `"chatroom-export"`. A bundle entry that is not a valid v1
  payload is listed as `not importable` and the other entries stay importable. A file whose
  top-level `kind` is not `"chatroom-export-bundle"` is refused whole with `IMPORT_NOT_AN_EXPORT`.
  A bundle with another `formatVersion` is refused with `IMPORT_UNSUPPORTED_VERSION`.
- `source` records the exporting chatroom and CLI version. It is metadata; import never reuses the
  chatroom id.
- `exportedAt` is the export clock reading.
- `checksum` is the lowercase hex SHA-256 of the canonical JSON of the twelve content properties.
  Canonical JSON sorts object keys, emits no whitespace, drops `undefined` object properties and
  writes `undefined` array items as `null`. `source`, `exportedAt`, `omitted` and `checksum` never
  affect the digest. Import recomputes it and refuses a mismatch with
  `IMPORT_CHECKSUM_MISMATCH`.
- The 12 content properties are `room`, `workspaces`, `agentConfigs`, `messages`, `messageQueue`,
  `tasks`, `backlog`, `artifacts`, `contexts`, `scheduledPrompts`, `savedCommands` and
  `skillCustomizations`. `room` is one object; the other eleven are arrays in that order.
- Every row has `_key` (a file-local ordinal such as `m12`, the reference unit) and
  `_creationTime` (informational; see Disclosures). References between rows are keys, not Convex
  ids. Content rows carry no Convex document ids and no user ids. `ownerId` fields are assigned to
  the importing user, and the only source identifier in the file is the top-level
  `source.chatroomId` metadata.
- `omitted` is the export's own manifest of what it did not carry. Its keys and reason wording come
  from the transfer registry; see the next section. `bytes` is present only for
  `chatroom_fileAttachments`, which is counted and measured.

### Bundle

```json
{
  "formatVersion": 1,
  "kind": "chatroom-export-bundle",
  "exportedAt": "<ISO-8601>",
  "source": { "machineId": "<id or null>", "cliVersion": "<cli version>" },
  "index": [
    {
      "sourceChatroomId": "<source chatroom id>",
      "name": "<room name or null>",
      "status": "active" | "completed",
      "teamStructureId": "<team id>",
      "lastActivityAt": 123 | null,
      "messageCount": 0,
      "taskCount": 0,
      "backlogCount": 0,
      "workingDirs": ["/path"],
      "omittedAttachments": { "count": 0, "bytes": 0 },
      "checksum": "<the payload's v1 checksum>"
    }
  ],
  "chatrooms": [ { "formatVersion": 1, "kind": "chatroom-export", "…": "…" } ],
  "checksum": "<lowercase hex SHA-256>"
}
```

- `index` and `chatrooms` have the same length and order. Each `index` entry describes one payload
  for the listing and pins that payload's own v1 `checksum`.
- The bundle `checksum` is `sha256Hex(canonicalJson({ formatVersion, kind, index }))`. It covers
  only those three properties, so re-exporting an unchanged machine at another instant yields the
  same digest. A changed index is `IMPORT_CHECKSUM_MISMATCH` and refuses the whole file.
- A changed payload no longer matches its index entry's `checksum`; that entry is marked
  `not importable` (also `IMPORT_CHECKSUM_MISMATCH`) and the other entries stay importable.
- `source`, `exportedAt` and the payload metadata are display-only; import never reads them for
  identity.

**The file is plaintext and contains conversation content.** Write it to a private directory, keep
it out of version control, and delete it when it is no longer needed. Every run that writes its file
prints the warning line `warning: this file is plaintext and contains conversation
content. Keep it private.` It is printed once, as the last line of the run.

## What is exported and what is not

The registry at `services/backend/src/domain/usecase/chatroom-transfer/registry.ts` is the single
source of truth. Exported tables are copied with a per-field rule; rebuilt tables are regenerated
from imported content; everything else is deliberately excluded. The export writes the excluded and
rebuilt decisions into `omitted`, using these exact reasons:

<!-- BEGIN GENERATED OMISSIONS — keep in sync with omittedManifest() -->

- `agentic_query_history` — User search and ask history is not carried in this PR (disclosed gap).
- `attachedWorkflows` — Deprecated workflow attachments are not carried.
- `backlogDeleted` — Backlog rows with status deleted are filtered out and counted.
- `chatroomWorkspaceAgentConfigInbox` — Machine inbox events are runtime delivery state.
- `chatroom_activeTaskHeaders` — Active task headers are derived from imported task state.
- `chatroom_agentDesiredConfigs` — Deprecated desired-config rows; replaced by launch requests.
- `chatroom_agentModelPresetSelections` — Per-user model preset selection; the importing user starts with no preset.
- `chatroom_agentRestartMetrics` — Runtime restart telemetry; not portable.
- `chatroom_agentRolePlacements` — One routing placement per (chatroom, role), derived from the imported launch configs.
- `chatroom_agentRoleStatusReadModel` — Agent status is a daemon projection of live processes.
- `chatroom_agentRuntimeStates` —
  Live agent process state; rebuilt by the daemon on the target machine.
- `chatroom_applyToMachineJobs` — Transient apply-to-machine run jobs; the retention sweep deletes them after seven days.
- `chatroom_capabilities_refresh_batches` — Runtime capability-refresh bookkeeping; not portable.
- `chatroom_capabilities_refresh_machine_results` —
  Runtime capability-refresh bookkeeping; not portable.
- `chatroom_connectionCloseRequests` — Live connection control messages; not portable.
- `chatroom_conversationModePreferences` — Per-user conversation mode preference. Deprecated compatibility storage for older clients; task delivery ignores this preference.
- `chatroom_documentHeaders` — Document list headers are derived from imported artifacts.
- `chatroom_favorites` — Per-user favorites; the importing user starts fresh.
- `chatroom_fileAttachments` —
  Binary attachments are not carried; the file records how many were left out.
- `chatroom_fileStorageSettings` — Chatroom storage policy; not content.
- `chatroom_fileStorageUsage` — Storage usage is per-user runtime accounting.
- `chatroom_integrations` — Integration credentials (bot tokens) are never exported.
- `chatroom_machineObservedWorkspaceViews` — Runtime machine observation; rebuilt by the daemon.
- `chatroom_machineTaskChanges` — Machine action stream task changes are runtime delivery state.
- `chatroom_messageReadModelState` — Read-model counters are derived from imported messages.
- `chatroom_messageReadModels` — Read models are derived from imported messages.
- `chatroom_observation` — Runtime observation timestamps; rebuilt by the daemon.
- `chatroom_participants` — Live connection state; participants rejoin the imported room.
- `chatroom_ephemeralSetups` — Ephemeral setup facts are runtime state; disposable children are never exported.
- `chatroom_read_cursors` — Per-user read position; absence means unread.
- `chatroom_skillActivations` — Runtime skill activation log; not portable.
- `chatroom_taskCounts` — Task counts are derived from imported tasks.
- `chatroom_taskDeliveryReceipts` — Delivery receipts describe the source run; not portable.
- `chatroom_promptSnapshots` — Captured prompt text is run evidence for the source room; never portable.
- `chatroom_promptDeliveries` — Delivery evidence describes the source run; not portable.
- `chatroom_timelineTaskStatusSignals` — Timeline signals are derived from imported task state.
- `chatroom_unreadStatus` — Unread markers are per-user runtime state.
- `chatroom_workflow_steps` — Deprecated workflow feature.
- `chatroom_workflows` — Deprecated workflow feature.
- `command_runner` — Command runner state is machine-local.
- `launchRequestsOtherTeam` — Launch requests for other teams are filtered out and counted.
- `launchRequestsSuperseded` —
  Older launch requests for the same workspace and role are superseded by the latest.
- `workspaceRemovals` — Workspaces removed before export are not carried.
- `workspace_caches` — Workspace caches are rebuilt by the target daemon.
- `workspace_requests` — In-flight workspace requests belong to the source daemon.

<!-- END GENERATED OMISSIONS -->

Rooms that once ran a separate lifecycle are now ordinary chatrooms and export as such.

Three registry decisions are not tables:

- **Families with one decision.** `workspace_caches` (rebuilt by the target daemon),
  `workspace_requests` (in-flight source-daemon requests) and `command_runner` (machine-local state)
  group tables that share one reason. `agentic_query_history` (the disclosed search/ask gap) also
  groups tables that share one reason.
- **Counted row filters.** `workspaceRemovals`, `backlogDeleted`, `launchRequestsOtherTeam` and
  `launchRequestsSuperseded` are rows the build drops and counts; their `omitted` entry carries the
  count instead of `null`.
- **Field drops.** Some exported rows omit individual fields (for example `attachedFileIds` on
  messages, `assignedTo` on backlog items, and deprecated team fields on the room). Those decisions
  live in the table's `fields` map and do not appear in `omitted`.

## Disclosures

- `_creationTime` is not restored. Every imported row receives the import time as its Convex
  `_creationTime`; relative order within a category is preserved, but the original timestamps are
  not. Row-level `createdAt`, `updatedAt` and `completedAt` fields that the registry marks `copy`
  are carried verbatim.
- Agentic-query history is not carried. User search/ask queries, their turns, runs and messages
  stay in the source deployment (the `agentic_query_history` family).
- Invalid and Windows-style paths are refused. Workspace `workingDir` values must be POSIX absolute
  paths after normalization. A relative path, a Windows drive/backslash path, or a path containing
  shell metacharacters fails the import with `IMPORT_INVALID_WORKING_DIR` before any write, naming
  every offending directory.
- File modes are POSIX-only. The export directory is created with mode `0700` and the export file
  with mode `0600`. On Windows the mode bits are ignored and the file is protected only by the
  containing directory's ACLs.
- An export of a chatroom with file attachments succeeds. Attachment rows and message references
  to them are left out. `omitted.chatroom_fileAttachments` records the count and total bytes, and
  the CLI prints `N attachment(s) not included (<size>)`. A count above 1000 is shown as
  `more than 1000`.
- The export has a size ceiling. A chatroom whose content would exceed 256 MiB is refused with
  `EXPORT_TOO_LARGE`, both while paging (an early approximate check) and on the exact serialized
  length. A bundle is refused when its running total would cross the ceiling.
- The browser reads the file into memory. The import dialog checks the 256 MiB ceiling before
  reading, then parses and validates locally. A file at the ceiling temporarily uses well over its
  own size in memory. No bytes are uploaded.
- Per-user state is not carried. The chatroom's standing-instruction history and user
  file-storage settings live in per-user tables with no chatroom or workspace key, so neither is
  exported or restored. Agentic-query history is likewise not carried.

## Consistency

Export reads each category through separate Convex queries, so the per-chatroom consistency
guarantee is **detection, not isolation**. Before reading, export records a stamp. The stamp covers the room's
activity fields, the newest row and change high-water marks for every paginated category, task
counts, and the attachment count. After paging it re-reads every mutable category and compares its
canonical JSON, then re-reads the stamp. Any difference refuses that chatroom with
`EXPORT_CHATROOM_CHANGED`; the caller is expected to run the export again, and the export never
retries itself.

A bundle is all-or-nothing. Each chatroom is read and checked independently. A chatroom that fails
is retried once, and if it still fails the whole bundle is discarded with `EXPORT_ALL_INCOMPLETE`.
No partial bundle is written.

Residual gap: an in-place edit of an old message's `content` during the export window is not
detected. Append-only categories are protected only by the stamp's newest-row high-water
mark. No product mutation edits message content, so this cannot be triggered through normal use.

## Import behaviour

- Import always creates a **new** chatroom owned by the importing user. It never merges into an
  existing room; importing the same file twice creates two chatrooms.
- Validation happens before any write: JSON shape, kind, version, checksum, row shape, duplicate
  keys, dangling references, the target team structure and every working directory. A refusal
  creates nothing.
- Writes are chunked. Rows are grouped into phase-ordered chunks with row and byte caps (200 rows
  and 1.5 MB per chunk). Rows reference each other through file keys. Any reference whose target
  is not in a strictly earlier chunk is patched by a `links` chunk after the targets exist.
- `--dry-run` performs validation and preflight, prints the same plan the write phase would use,
  prints `dry run: nothing was written`, and makes no write call.
- No agent is started. A successful import ends with `no agents were started`; the daemon starts
  nothing until the user asks it to.
- Agent configs (the last launch sent per role) are restored only when the target machine reports
  the harness and the workspace survives. A config is skipped with one of these reasons:
  `no_workspace`, `working_dir_mismatch` when its `workingDir` differs from its workspace's
  normalized directory, `non_remote_agent_type`, `empty_model`, or `harness_unavailable`. It is also
  skipped with `superseded_by_merge` when an older row for the same surviving workspace and role is
  superseded by the last one. A skipped config is reported and the import still completes. A plain error from
  the shared agent-config save is reported as `IMPORT_CHUNK_FAILED` with its message, which rolls
  the import back.
- Scheduled prompts are imported paused: `isRunnable` is written `false`. `disabledReason` is
  kept only when the source prompt was `completed` or `failed` (otherwise set to `user`). Nothing
  fires before the user reviews it.
- Non-terminal tasks are reset to `pending` and lose `acknowledgedAt`, `startedAt`,
  `deliveryFailure` and `sessionPolicyConsumedAt`. Terminal statuses are carried verbatim.
- Duplicate workspaces (the same normalized working directory) collapse to one survivor; refs are
  rewritten to it and `fileTreeSyncEnabled` survives if any member enabled it.

## Failure and rollback

- Chunks are never retried. A failed chunk is `IMPORT_CHUNK_FAILED`, and the driver rolls that
  chatroom back instead of replaying a partial write. Other selected chatrooms are unaffected.
- Rollback deletes the new chatroom's rows by chatroom id, in child-first order, so no scan is
  needed. It repeats in budgeted calls until one call deletes nothing; there is no call-count
  limit, and a room of any size drains. A call that deletes nothing reports
  `rollback made no progress`, the only stop. The room row is deleted last, after every other table
  drains. The new chatroom id is printed at `import started`, before any chunk lands.
- A rolled-back import exits `1` with `IMPORT_ROLLED_BACK` and says the import did not complete and
  no rows were kept.
- A failed rollback exits `1` with `IMPORT_ROLLBACK_FAILED` and names the orphan chatroom id. It says
  the room may still exist **and may be active; archive or delete it in the webapp**. Rollback
  refuses active rooms, so a failed rollback can leave an active room that the user must archive or
  delete.
- The importing room may be visible as `completed` between `begin` and `finalize`. It becomes the
  exported status only when finalize runs.
- Rollback uses the same guard as every import write. It accepts the room only while it is
  `completed`, owned by the caller, and younger than 24 hours (`IMPORT_WINDOW_MS`). `finalizeImport`
  sets the status from the plan, so a room finalized as `completed` (source status `completed`)
  remains rollback-able until the window closes. Finalize does not protect it. A room finalized as
  `active` is refused by rollback. If finalize commits and the response is then lost, that complete
  room stays, and the user must archive or delete it in the webapp. The window also stops the
  mutation from deleting unrelated chatroom history. A killed process that leaves an archived,
  partial chatroom leaves it past that window eventually. The user can archive or delete it
  with the id printed at `import started`.
- `SIGINT` and `SIGTERM` during the write phase abort the chatroom in progress and trigger the same
  rollback. The remaining selected chatrooms are reported as not started.
- Residual: registering an imported workspace enqueues a `daemon.gitRefresh` command into
  `chatroom_machineCommandInbox`. That table is machine-keyed, so rollback does not remove the
  command. It is a read-only refresh that expires by its TTL and has no chatroom content.

## Webapp

### Export

- Entry point: the Machines tab's per-machine card menu, **Export chatrooms**. It is the only export
  entry point; the chatroom sidebar, the selector card and the selector table have no export action.
- The browser builds the same payload bytes and file names as the CLI by calling the shared
  `runExportBundle` code. It then saves the file with an anchor download. Nothing is
  uploaded to Convex.
- "Export chatrooms" on a machine card produces one
  `chatroom-all-<machineId>-<timestamp>.json` bundle.
- The machine export shows its listing, exporting progress, empty state, success state, and the
  `EXPORT_ALL_INCOMPLETE` failure with the failed chatroom ids. It also shows the `EXPORT_TOO_LARGE` failure
  with the size limit. A failed export writes no file.
- Export runs only while the user asks; there is no background or scheduled export.

### Import

- Entry point: a machine card's **Import chatrooms…** menu item on the Machines tab
  (`/app/machines`). The dialog is locked to that card's machine and shows an **Import to** strip.
  There is no import button on the chatroom landing page or sidebar.
- The dialog has four steps: **File**, **Select**, **Progress** and **Results**. The file is chosen
  with a native file input and read with the browser's file API; it is never uploaded.
- The dialog calls the same `parseTransferFile`/`selectEntries` code as the CLI, so listing,
  validation, `not importable` entries and checksums behave identically. The size gate runs before
  the file is read.
- Select shows the same per-entry fields as the CLI listing and a select-all control. It also shows
  the target machine in the strip (the card's machine; it may be offline). Results show each imported
  chatroom as a link to
  `/app/chatroom?id=<new id>`, each failure with its code and message. They allow retrying the
  failed/skipped entries while leaving successful ones unselectable.
- Stop/cancel aborts the import in progress and waits for its rollback; close is blocked while the
  rollback runs. The engine writes through `chatroomImport.begin/applyChunk/finalize/rollback`
  only; there is no upload route or Convex action for a transfer file.
- A killed tab cannot run rollback. The dialog records the in-progress import in `localStorage`
  with a heartbeat. The next visit shows an interrupted-import notice on the Machines page, the
  chatroom sidebar and the chatroom list. The notice does not name a machine. A room finalized as
  `active` cannot be rolled back, exactly as in the CLI.

## Machine backups

### What a backup is

- A backup is the local Convex stack's archive produced by `convex export --include-file-storage`.
  The local dashboard writes it to `services/backend/.convex/user-backups` on that machine as
  `backup-YYYYMMDD-HHMMSS.zip`.
- The inventory counts only files matching `backup-YYYYMMDD-HHMMSS.zip` (D12). The local dashboard
  lists any `*.zip`, so the two counts can differ when stray zips exist; this is intentional.
- Backups are created only by the local dashboard. This feature reports and downloads the ones that
  exist; it never creates, schedules, restores or imports one.

### Listing backups

- The Machines tab's expanded card contains the Backups section. Nothing is requested until the
  user presses **Check backups**; expanding the card does not start a request.
- The request is a `daemon.reportMachineBackups` machine command answered by
  `machineBackups.reportInventory`. The reply is a snapshot: count, newest timestamp, total size,
  the directory, and up to 200 entries (the rest sets `truncated`).
- The section shows the empty state, the machine-offline state, the no-local-stack state (a cloud
  machine), the connecting state, the daemon-timeout state with a retry. It also shows read failures.
- A completed snapshot expires after 10 minutes. Pressing **Check backups** again, or **Refresh**,
  asks the daemon for a new snapshot.

### Downloading one backup

- Download always opens a warning first, including **Try again** and **Request again**. The
  warning names the machine and says the archive contains the whole local Convex deployment,
  including bot tokens and session data; focus starts on Cancel.
- Confirming enqueues `daemon.uploadMachineBackup`. The daemon reports the file's size, mints an
  upload URL, posts the bytes to Convex storage, reports the SHA-256 and size, then re-stats the
  file. Only a regular, non-symlink `backup-YYYYMMDD-HHMMSS.zip` is served; the daemon never
  creates the directory and refuses a file that changed during the upload.
- The states are: **Requested** → **Preparing** (elapsed counter) → **Ready** (expiry counter) →
  **Downloading** (byte progress) → **Done**, with Cancel at every active state.
- If the stream fails or is interrupted after a URL was minted, the row stays **Downloading** but
  the prepared copy is still valid. The panel offers **Save file** again (with **Discard copy**)
  until the copy is saved, discarded, or expires. Save re-mints a fresh URL for that attempt.
- The stored copy is ephemeral:
  - It is deleted when the browser has received the expected number of bytes and
    `writeDownloadConfirmation` succeeds. The app retries the confirmation, and says so if the
    cloud copy could not be removed.
  - Cancel deletes it immediately.
  - It expires 1 hour after it became ready, or 1 hour after the last download started.
  - Deleting the machine deletes it with the machine purge.
  - Terminal rows are kept for 10 minutes so the result can be read, then the cron deletes them.
  - Residual limit: a blob the daemon uploaded but never reported (`reportUploaded` exhausted its
    retries or the daemon died mid-upload) is not swept. The row never records its `storageId`, so
    the cron cannot know about it. No `_storage` sweep is run because it could delete blobs
    that belong to other features. A later report for the same request deletes such a blob through
    the orphan guard. Otherwise it stays in storage until the deployment is cleaned manually.
- One download at a time per machine. A second request while one is active is refused
  (`BACKUP_REQUEST_ACTIVE`); the other rows are disabled with an explanation.
- A backup larger than 256 MiB is listed but cannot be downloaded (`BACKUP_TOO_LARGE`); the row
  says to copy it from the machine directly.
- An offline machine is refused (`MACHINE_OFFLINE`) rather than queued: an upload queued for later
  would be stale.
- Access is owner-only through the session. No query returns `storageId`, `sha256` or a URL;
  `createDownloadAccess` (a mutation) mints a fresh URL for one attempt and never stores it. The
  URL is an unauthenticated bearer capability for its short lifetime. It is only minted for the
  owner, and the blob is deleted as soon as receipt is confirmed.
- The download is a `fetch` stream, not an anchor download, so byte receipt is observable. If the
  body is shorter than the reported size, the download fails with `size_mismatch` and no file is
  saved. The saved file is the backup exactly as the daemon uploaded it.

## Registry

`services/backend/src/domain/usecase/chatroom-transfer/registry.ts` is the source of truth for what
the export carries, what the import rebuilds and what is left behind. Every chatroom-keyed table
must be classified there, either individually in `CHATROOM_SCOPED_TABLES` or through one family in
`CHATROOM_SCOPED_FAMILIES`. A new table that is not classified fails
`services/backend/src/domain/usecase/chatroom-transfer/registry.spec.ts`. That spec also checks field
rules, ref targets, rebuilt reasons, `omittedManifest()` entries, and every rollback/index
descriptor against an empty database.

The machine backup request table is machine-keyed, not chatroom-keyed, and lives in
`MACHINE_SCOPED_TABLES` instead.

See [chatroom transfer registry](/architecture/chatroom-transfer-registry.md) for the rule and the
three table families in more detail.
