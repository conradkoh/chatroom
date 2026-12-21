# Database Cleanup Policies

This document describes the automated TTL-based cleanup crons that prevent unbounded growth of database tables.

## Overview

All cleanup functions run as Convex `internalMutation` cron jobs. They process records in batches to stay within Convex mutation time/write limits. Functions that may have large backlogs use **self-rescheduling**. If a batch is fully consumed, the function schedules another immediate run via `ctx.scheduler.runAfter(0, ...)` to continue processing without waiting for the next cron interval.

## Cleanup Schedule

| Table                                   | Cleanup Strategy                 | TTL / Condition                                                                                                                                                                                                                                                                                      | Batch Size                                 | Schedule         | File                       | Notes                                                                                                                                                                                  |
| --------------------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ---------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `chatroom_machineCommandInbox`          | Age-based / lease recovery       | Command deadline                                                                                                                                                                                                                                                                                     | 2,000                                      | Every 15 min     | `machineCommandCleanup.ts` | Recovers expired claims every minute                                                                                                                                                   |
| `chatroom_commandOutput`                | Age-based (terminal runs)        | 7 days                                                                                                                                                                                                                                                                                               | 500 chunks (50 runs)                       | Hourly           | `storageCleanup.ts`        | Deletes output chunks for completed/failed/stopped runs                                                                                                                                |
| `chatroom_commandRuns`                  | Age-based (terminal status)      | 30 days                                                                                                                                                                                                                                                                                              | 500                                        | Daily            | `storageCleanup.ts`        | Also deletes remaining output chunks                                                                                                                                                   |
| `chatroom_workspaceCommitDetail`        | Age-based                        | 30 days                                                                                                                                                                                                                                                                                              | 500                                        | Daily            | `storageCleanup.ts`        |                                                                                                                                                                                        |
| `chatroom_workspaceFullDiff`            | Age-based                        | 24 hours                                                                                                                                                                                                                                                                                             | 200                                        | Hourly           | `storageCleanup.ts`        | Part of cached content cleanup                                                                                                                                                         |
| `chatroom_workspaceFileContent`         | Age-based                        | 24 hours                                                                                                                                                                                                                                                                                             | 200                                        | Hourly           | `storageCleanup.ts`        | Part of cached content cleanup                                                                                                                                                         |
| `chatroom_workspaceDiffRequests`        | Age-based                        | 24 hours                                                                                                                                                                                                                                                                                             | 200                                        | Hourly           | `storageCleanup.ts`        | Part of cached content cleanup                                                                                                                                                         |
| `chatroom_workspaceFileContentRequests` | Age-based                        | 24 hours                                                                                                                                                                                                                                                                                             | 200                                        | Hourly           | `storageCleanup.ts`        | Part of cached content cleanup                                                                                                                                                         |
| `chatroom_workspaceFileTree`            | Stale scannedAt                  | 30 days                                                                                                                                                                                                                                                                                              | 500                                        | Daily            | `chatroomCleanup.ts`       | Self-reschedules if batch full                                                                                                                                                         |
| `chatroom_read_cursors`                 | Orphaned (chatroom deleted)      | —                                                                                                                                                                                                                                                                                                    | 500 scan / 300 delete cap                  | Daily            | `chatroomCleanup.ts`       | Delete-capped to prevent infinite loops                                                                                                                                                |
| `chatroom_machines`                     | Inactive or stale host sync      | 90 days                                                                                                                                                                                                                                                                                              | 50 per scan                                | Daily            | `chatroomCleanup.ts`       | Starts a shared machine deletion (tombstone + scheduled purge of every `MACHINE_SCOPED_TABLES` table); workspaces soft-detached                                                        |
| `chatroom_machineDeletions`             | Completed tombstone retention    | 7 days after `updatedAt` (`MACHINE_DELETION_RETENTION_MS`); failed tombstones kept                                                                                                                                                                                                                   | 100                                        | Every 5 min      | `machineDeletion.ts`       | Sweep also restarts dead purge chains                                                                                                                                                  |
| `chatroom_repositoryLedgerRequests`     | Expiry (`expiresAt`)             | Pending: 5 min (`MACHINE_COMMAND_DAEMON_ROUTINE_TTL_MS`); terminal: 10 min after completion (`REPOSITORY_LEDGER_SNAPSHOT_TTL_MS`)                                                                                                                                                                    | 100 rows, 20 chunk reads per run           | Every 5 min      | `repositoryLedger.ts`      | Deletes each row's chunks first; reschedules when the batch is full or the chunk budget stops it early                                                                                 |
| `chatroom_repositoryLedgerChunks`       | Deleted with its request         | —                                                                                                                                                                                                                                                                                                    | 10 per request read                        | With its request | `repositoryLedger.ts`      | Transient snapshot entries; never a durable table                                                                                                                                      |
| `chatroom_machineBackupRequests`        | Expiry (`expiresAt`)             | Pending: 5 min (`MACHINE_COMMAND_DAEMON_ROUTINE_TTL_MS`); preparing: 10 min; ready/downloading: 1 hour after ready or last download start (`MACHINE_BACKUP_READY_TTL_MS`); terminal: 10 min (`MACHINE_BACKUP_TERMINAL_RETENTION_MS`); inventory snapshot: 10 min (`MACHINE_BACKUP_INVENTORY_TTL_MS`) | 50                                         | Every 1 min      | `machineBackups.ts`        | Deletes the `_storage` blob before the row; a non-terminal row past expiry is failed (`daemon_timeout`) or expired; reschedules when the batch is full                                 |
| `chatroom_folderBrowseSessions`         | Expiry (`expiresAt`)             | 10 min idle (`FOLDER_BROWSE_IDLE_TTL_MS`), refreshed by `open`, `navigate`, and `search`; deleted immediately by `close`; at most 3 per user and machine (oldest evicted)                                                                                                                            | 100                                        | Every 5 min      | `folderBrowse.ts`          | Deletes the listing and search rows first; reschedules when the batch is full                                                                                                          |
| `chatroom_folderBrowseListings`         | Deleted with its session         | —                                                                                                                                                                                                                                                                                                    | 1 per session                              | With its session | `folderBrowse.ts`          | One current listing; never history                                                                                                                                                     |
| `chatroom_folderBrowseSearches`         | Deleted with its session         | —                                                                                                                                                                                                                                                                                                    | 1 per session                              | With its session | `folderBrowse.ts`          | One current search result; never history                                                                                                                                               |
| `chatroom_participants`                 | Orphaned (chatroom deleted)      | —                                                                                                                                                                                                                                                                                                    | 500 scan / 300 delete cap                  | Daily            | `chatroomCleanup.ts`       | Delete-capped to prevent infinite loops                                                                                                                                                |
| `cliSessions`                           | Inactive + stale                 | 30d (inactive) / 90d (stale)                                                                                                                                                                                                                                                                         | 500                                        | Daily            | `chatroomCleanup.ts`       | Two passes with dedup Set to prevent double-delete                                                                                                                                     |
| `cliAuthRequests`                       | Terminal status age              | 7 days                                                                                                                                                                                                                                                                                               | 500                                        | Daily            | `chatroomCleanup.ts`       | Targets expired, denied, approved requests                                                                                                                                             |
| `chatroom_tasks`                        | Terminal status age              | 60 days                                                                                                                                                                                                                                                                                              | 500                                        | Daily            | `chatroomCleanup.ts`       | Uses completedAt with \_creationTime fallback                                                                                                                                          |
| `chatroom_fileAttachments`              | Age-based (unbound)              | `pending_upload` 15 min / `uploaded` 60 min                                                                                                                                                                                                                                                          | 100                                        | Every 15 min     | `fileAttachments.ts`       | Self-reschedules when a batch is full                                                                                                                                                  |
| `chatroom_applyToMachineRuns`           | Terminal retention (`expiresAt`) | 7 days after completion (`APPLY_TO_MACHINE_RETENTION_MS`); terminal statuses are `complete`, `cancelled`, `stale_source`, `failed`                                                                                                                                                                   | 50 runs (stale/expired), 100 jobs per pass | Every 1 min      | `applyToMachine.ts`        | Sweep restarts stale `discovering` runs and active lanes below max restarts, fails stuck work at the cap, completes settled runs, and deletes expired runs, jobs and lanes in batches. |
| `chatroom_applyToMachineRunLanes`       | Deleted with its run             | Deleted after the run's jobs and before the owning run                                                                                                                                                                                                                                               | 50 lanes per pass                          | Every 1 min      | `applyToMachine.ts`        | At most 8 lanes per run. Stale active lanes restart with `chainToken + 1` below max restarts, fail the head job at the cap, and retire on terminal runs.                               |
| `chatroom_applyToMachineJobs`           | Deleted with its run             | Deleted before the owning run and its lanes in `by_run_createdAt` order, within a shared `APPLY_TO_MACHINE_TARGET_DELETE_BATCH` = 100 delete budget per pass                                                                                                                                         | 100 per pass                               | Every 1 min      | `applyToMachine.ts`        | The run and its lanes are deleted only when no job rows remain; self-reschedules while a batch is full.                                                                                |

## Self-Rescheduling Pattern

For tables that may accumulate large backlogs, cleanup functions check whether the number of deleted records equals the batch size. If so, more records likely remain and the function schedules an immediate follow-up run:

```ts
if (deleted === BATCH_SIZE) {
  await ctx.scheduler.runAfter(0, internal.chatroomCleanup.cleanupFunctionName);
}
```

This ensures eventual convergence without overloading a single mutation. Functions using this pattern:

- `chatroomCleanup.cleanupWorkspaceFileTree` (batch 500)
- `chatroomCleanup.cleanupMachines` (batch 50, reschedules if more machines remain)
- `chatroomCleanup.cleanupCliSessions` (batch 500)
- `chatroomCleanup.cleanupCliAuthRequests` (batch 500)
- `chatroomCleanup.cleanupCompletedTasks` (batch 500)
- `fileAttachments.expireStaleUploads` (batch 100)
- `repositoryLedger.cleanupExpiredLedgerRequests` (batch 100)
- `machineBackups.cleanupExpiredBackupRequests` (batch 50)
- `folderBrowse.cleanupExpiredFolderBrowseSessions` (batch 100)

### Machine backup requests

`machineBackups.cleanupExpiredBackupRequests` runs every minute. A terminal row past `expiresAt`
is deleted, and any remaining `_storage` blob is deleted first. A non-terminal row past `expiresAt`
is failed with `daemon_timeout` (requested or preparing) or moved to `expired` (ready or
downloading); both paths delete a stored blob. The inventory snapshot has no blob and is deleted
after its 10-minute TTL. The job processes 50 rows per run and reschedules itself when the batch is
full.

### Folder browse sessions

`folderBrowse.cleanupExpiredFolderBrowseSessions` runs every five minutes and deletes browse
sessions whose `expiresAt` has passed, together with their one listing document and one search
document. `expiresAt` is ten minutes after `open` and is refreshed by every `navigate` and
`search`; reads never write, so an idle picker expires without traffic. `close` deletes all three
rows immediately when the user selects a folder or cancels, and `open` evicts the oldest session
beyond three per user and machine. One run removes at most 100 sessions and reschedules itself when
the batch is full, so an abandoned session is gone within about 15 minutes.

### File attachment upload expiry

Unbound `chatroom_fileAttachments` rows are removed by
`fileAttachments.expireStaleUploads`. `pending_upload` rows expire 15 minutes
after creation (no blob, no usage change), and `uploaded` rows expire 60 minutes
after upload (blob deleted, usage decremented). `attached` rows belong to a
delivered handoff and are never expired by this job.

The upload HTTP action stores the blob before binding it to the row. If the
process crashes between `ctx.storage.store` and `completeUpload`, one orphaned
blob can remain. This residual risk is accepted; no `_storage` sweep exists yet.

### Delete-Capped Orphan Detection

Orphan-detection cleanups (`cleanupReadCursors`, `cleanupParticipants`) use a different strategy to avoid infinite reschedule loops when most records are valid:

1. Scan up to 500 records ordered by `_creationTime`
2. Delete orphans up to a cap of 300 per mutation
3. Only reschedule if the delete cap was hit (meaning more orphans likely exist)
4. If no orphans found (or fewer than cap), stop — no reschedule

This prevents the pathological case where the cron infinitely reschedules to re-scan the same valid records.

## Machine Deletion

A machine deletion always goes through the shared `startMachineDeletion` use case
in `services/backend/src/domain/usecase/machine/delete-machine.ts`. That covers
deletion by a user through `machines.deleteMachine` or by the 90-day inactive
cleanup.

1. **Tombstone first.** In one transaction the use case writes a
   `chatroom_machineDeletions` row (`status: 'purging'`). It deletes the
   `chatroom_machines` row together with its status, liveness, capabilities and
   available-models projections. Deleting the machine row revokes daemon authority:
   every daemon mutation authorizes through `requireMachineOwner` → `checkAccess`,
   which reads that row. `machines.register` refuses to create a machine while a
   `purging` tombstone exists.
2. **Budgeted, resumable purge.** The remaining machine data is purged by
   `machineDeletion.purgeBatch`. It walks `MACHINE_SCOPED_TABLES` in
   `services/backend/src/domain/usecase/machine/machine-scoped-tables.ts` in
   budgeted slices and reschedules itself until a full pass returns no rows. An
   empty verification pass marks the tombstone `completed`.
   `machineDeletion.sweepMachineDeletions` (every 5 minutes) restarts purge chains
   that died and prunes completed tombstones after 7 days.
3. **The registry is the contract.** `MACHINE_SCOPED_TABLES` is the authoritative
   list of what a machine deletion purges. A new table with a top-level `machineId`
   field must be registered there or listed in `MACHINE_SCOPED_EXEMPTIONS` with a
   reason; `src/domain/usecase/machine/machine-scoped-tables.spec.ts` fails when it
   is neither.
4. **What survives.** Workspaces are soft-detached (`removedAt` set, primary
   workspace pointer cleared) rather than deleted, so chatroom history keeps its
   workspace references. Chatrooms, messages and participants are preserved.
   Orphan capabilities projections (a capabilities row with no machine) are still
   cleaned inline by the 90-day cleanup.

The 90-day cleanup hands each stale machine to `startMachineDeletion` with
`initiatedBy: 'system'`, `requireOffline: false` and `inlineBudget: 0`. Only the
tombstone and authority revocation run inline, and the purge is always scheduled.
User-initiated deletes run the first purge slice inline within
`MACHINE_PURGE_BUDGET` and require the machine to be offline.

Behaviour change from the previous inline cascade: the 90-day path used to
hard-delete workspaces and cover roughly 30 of the ~60 machine-keyed tables. Those
tables were listed by hand and already stale. It now soft-detaches workspaces and
covers every table in `MACHINE_SCOPED_TABLES`.

Machines are processed 50 per run by `cleanupMachines` from the capability
projection scan, and the job reschedules itself while a batch is full. The purge
itself is not inline: each machine schedules its own
`machineDeletion.purgeBatch` chain.

Every registered machine writes a capability row with `lastSeenAt`, so the
capability scan is the only 90-day machine scan.

Ephemeral chatroom setup no longer uses ephemeral machines. The Docker-era
`chatroom_machines` rows with `type: 'ephemeral'` are filtered out of machine
queries and deleted by the Phase 1 `purgeEphemeralFleetMachines` migration. The
same release runs `purgeEphemeralMachineCredentials`,
`unsetEphemeralSetupMachineId` and `unsetMachineDockerAvailability` to clear the
other retired fields. On startup, the daemon removes legacy credential files
left on disk under the retired fleet roots, as described in
[`docs/features/ephemeral-chatroom.md`](features/ephemeral-chatroom.md).
Phase 2 drops the legacy schema fields and table after the
verification queries in
[`docs/migrations/v1.174.0-remove-ephemeral-machine-fleet.md`](migrations/v1.174.0-remove-ephemeral-machine-fleet.md)
report no remaining rows.

### Apply to machine runs

`applyToMachine.sweep` runs every minute. Each run uses at most
`APPLY_TO_MACHINE_WORKER_POOL_SIZE` = 8 parallel lane chains
(`chatroom_applyToMachineRunLanes`). The sweep restarts stale `discovering` runs
and stale active lanes whose scheduler chain went stale. Below
`APPLY_TO_MACHINE_MAX_RESTARTS` a lane restart increments `restartCount` and
`chainToken`. At the cap the sweep fails the lane's head pending job, updates the
lane counters, and resumes the lane; a stuck `discovering` run becomes `failed`.
Stale active lanes of a `discovering` run stay active with a fresh `updatedAt` so
discovery can start them. Stale lanes of a terminal run are retired to `finished`
without touching counts. A stale `running` run whose lanes are all
finished and whose processed total matches `totalTargets` is completed as a
fallback for a lost `settleRun`. Terminal runs keep their jobs and lanes for seven
days (`APPLY_TO_MACHINE_RETENTION_MS`). After expiry the sweep deletes job rows
first within a shared budget of 100 per pass, deletes the lane rows, deletes the
run only when no jobs remain, and reschedules itself when a batch fills or more
runs are waiting.

## Source Files

- `services/backend/convex/machineCommandCleanup.ts` — Machine command inbox cleanup and lease recovery
- `services/backend/convex/storageCleanup.ts` — Command output, runs, commit details, cached content
- `services/backend/convex/chatroomCleanup.ts` — File trees, cursors, machines, participants, sessions, auth requests, tasks
- `services/backend/convex/fileAttachments.ts` — File attachment upload expiry
- `services/backend/convex/repositoryLedger.ts` — Ledger snapshot requests, chunks, and expiry
- `services/backend/convex/machineBackups.ts` — Machine backup requests, ephemeral blobs and their expiry
- `services/backend/convex/applyToMachine.ts` — Apply to machine run sweep, lane and job deletion, and dead-chain recovery
- `services/backend/convex/crons.ts` — Cron job registration
