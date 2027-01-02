---
type: best-practice
title: Machine management invariants
description: Tombstone-first machine deletion, cross-user identity recovery, the MACHINE_SCOPED_TABLES registry rule, lazy project roots/ledger, command nudges and the per-row Machines action area.
tags: [machines, convex, deletion, registry, daemon]
status: stable
---

# Machine management invariants

## Deletion golden path

- One use case, `startMachineDeletion` (`services/backend/src/domain/usecase/machine/delete-machine.ts`), serves both callers:
  - user: `machines.deleteMachine` (`services/backend/convex/machines.ts`), offline-only (`requireOffline: true`), first purge slice inline with `MACHINE_PURGE_BUDGET`;
  - system: `chatroomCleanup.cleanupMachines` (90 days since `lastSeenAt`), `requireOffline: false`, `inlineBudget: 0`.
- Tombstone-first: in one transaction the use case runs the guards (ownership always; offline proof for a session-initiated delete, never for the 90-day cleanup). It inserts a `chatroom_machineDeletions` row (`status: 'purging'`) and deletes the `chatroom_machines` row. With `inlineBudget: 0` the purge is only scheduled.
- Deleting the machine row revokes daemon authority: every daemon mutation authorizes through `requireMachineOwner` → `checkAccess`, whose `getMachineByMachineId` dependency reads `chatroom_machines` (`services/backend/modules/auth/accessCheck.ts`). Every machine endpoint is session-only.
- `machines.register` only creates a machine when no `purging` tombstone exists for that `machineId`; otherwise it throws `MACHINE_DELETION_IN_PROGRESS`. Repeating a delete after completion returns `already_deleted`.
- A daemon that is still running but was marked offline by a stale heartbeat can re-register as a new machine after a purge completes. So a "deleted" machine can reappear until the daemon is stopped.
- Purge runs in budgeted batches through `machineDeletion.purgeBatch`; an empty verification pass marks the tombstone `completed`. `machineDeletion.sweepMachineDeletions` (every 5 minutes) restarts dead chains, fails them after `MACHINE_PURGE_MAX_RESTARTS` (10), and prunes completed tombstones after `MACHINE_DELETION_RETENTION_MS` (7 days). Failed tombstones are kept.

## Ephemeral chatrooms and retired machine fleet

- Ephemeral chatroom setup is host-only. It creates no ephemeral machine row and
  mints no machine credential. The workspace host copies the parent workspace
  under `~/.chatroom/fleets/<urlHash>/workspaces/<project>-<chatroomId>`. The
  `<project>` segment is the sanitized parent folder name (at most 40 chars);
  when no prefix survives, the folder is `workspaces/<chatroomId>`. The host
  registers that copy as the child's primary workspace on the parent's source
  machine. The source machine daemon runs the child agents in the copied folder.
- The workspace host is not a registered machine. It publishes presence in
  `chatroom_fleetHosts` and claims start and delete requests over its own stored
  CLI session. `machines.register` refuses a retired ephemeral machine id, and
  `machines.deleteMachine` refuses an ephemeral row.
- Retry after a failed attempt removes the child's old workspace and primary rows
  and clears `copyCompletedAt` and `copyHostId`. Every host that may hold an
  earlier copied folder stays in `staleCopyHostIds`. A new copy on the same host
  removes that host from the list.
- Delete and completion queue host cleanup for every recorded host (current copy
  host, claimed request host and stale retry hosts). Each host removes every
  `workspaces/` folder for the chatroom id: legacy `<chatroomId>` and any
  `<project>-<chatroomId>`. The first host acknowledges, then the queue moves to
  the next host through `remainingCleanupHostIds`. The final acknowledgement
  removes the setup and workspace facts. Completion keeps the completed room;
  delete removes it.
- `writeEphemeralWorkspaceCopied` validates an existing primary workspace against
  the reported source machine and normalized path. A matching primary is
  idempotent; a mismatched primary is removed and rebound to the new copy.
- Phase 1 keeps the legacy schema shapes for old deployments. The
  `purgeEphemeralFleetMachines` migration deletes `type: 'ephemeral'` machine rows,
  `unsetEphemeralSetupMachineId` unsets the setup field, and
  `unsetMachineDockerAvailability` clears the deprecated Docker capability fields.
  `listMachineLastSeen`, `listMachineConnectivity`, `listMachines` and
  `getMachineUsage` filter out retired ephemeral rows. Phase 2 removes the legacy
  members after the verification queries in the migration record pass.
- No production path writes ephemeral machine credential files to disk. The main
  daemon and the workspace host daemon run `cleanupLegacyEphemeralCredentials`
  on startup. It removes legacy `.token`, `.auth-token` and `.github-token`
  files and empty `credentials/` directories under
  `~/.chatroom/fleets/*/credentials`, `~/.chatroom/fleet/credentials` and
  `~/.chatroom/fleet-retired-*/credentials`. It keeps workspaces,
  outbox, state, logs and unrelated data. Missing roots are a no-op; errors warn
  without blocking startup.
- The 90-day cleanup still scans the capability `lastSeenAt` index for active
  registered machines. Phase 2 removes the legacy machine type filter and retired
  helpers after the verification queries pass.

## Machine backup requests

- Backups are listed and downloaded on demand from a machine's daemon; nothing is uploaded
  proactively and no scheduled backup creation exists. The daemon reads
  `services/backend/.convex/user-backups` and serves only files named
  `backup-YYYYMMDD-HHMMSS.zip` (`BACKUP_FILENAME_PATTERN` in
  `packages/shared/src/domain/machine-backup.ts`).
- One machine-keyed table, `chatroom_machineBackupRequests` (`services/backend/convex/schema.ts`),
  carries both kinds:
  - `inventory`: a transient snapshot of the daemon's directory, stored inline on the row
    (`backups`, `totalCount`, `totalBytes`, `newestAt`, `truncated`, `inventoryDir`,
    `stackFound`); it owns no blob.
  - `download`: a request that owns at most one `_storage` blob. The row is
    `requested → preparing → ready → downloading → downloaded`, with `failed` (before ready),
    `cancelled` (user) and `expired` (ready/downloading past expiry) side exits.
    `services/backend/src/domain/usecase/machine-backup/lifecycle.ts` is the only place that
    computes `expiresAt`.
- The stored copy is ephemeral. It is deleted when the browser confirms receipt
  (`writeDownloadConfirmation`), on cancel, and when it expires (1 hour after ready or after the last
  download start). It is also deleted when the machine is deleted. Terminal rows are retained for 10 minutes so
  the UI can read the final state, then the cron deletes them and any leftover blob.
  - Residual limit: an upload the daemon never reported leaves an unreferenced blob (the row has
    no `storageId`). No `_storage` sweep runs, so only a later report for that request can delete
    it through the orphan guard.
- Access is owner-only through `requireMachineOwner`/session checks. No query returns `storageId`,
  `sha256` or a URL. `createDownloadAccess` (a mutation) mints a fresh URL for one attempt; the URL
  is never stored. The webapp warns that the archive contains the whole local Convex deployment,
  including bot tokens and session data.
- `MACHINE_SCOPED_TABLES` registers `chatroom_machineBackupRequests` with a `deleteRow` descriptor
  that deletes the blob before the row, so a machine delete cannot leave a stored copy. The table
  is **not** in `CHATROOM_SCOPED_TABLES`: it is machine-keyed and carries no chatroom content.
- One cron, `machineBackups.cleanupExpiredBackupRequests` (every minute, batch 50,
  self-rescheduling), expires or deletes rows past `expiresAt`. See
  [cleanup policies](../../docs/cleanup-policies.md).
- UI: the Machines tab's expanded card mounts the Backups section
  (`apps/webapp/src/modules/chatroom/features/machines/`) only while expanded; the first request
  happens on "Check backups", never on mount. The local dashboard's Backups panel is a separate,
  existing surface and is unchanged (D12 explains why the counts can differ).

## Identity conflict recovery

- `machines.register` throws `MACHINE_OWNED_BY_ANOTHER_USER` when a session reuses another user's machineId. The guard is unchanged and the foreign row is never modified.
- The host daemon rotates the local identity once per startup on that code. It writes a new UUID for the current URL through the atomic writer, logs the old and new ids, retries `register` once, and continues with the new id. The rotation budget is per process.
- A non-network register failure is fatal. The daemon prints the real message, releases the lock, and exits 1 before `markDaemonOnline`. A network failure keeps the existing retry loop.
- `chatroom machine reset` performs the same local change on request. It needs confirmation or `--yes`, makes no backend call, and deletes nothing.
- Old machine-scoped local state stays on disk and is no longer used. Chatrooms bound to the old id must be rebound. `chatroom auth status` reports backend ownership without revealing the owner.

## Registry rule

- A new machine-keyed table must be added to `MACHINE_SCOPED_TABLES` (or `MACHINE_SCOPED_EXEMPTIONS` with a reason); the coverage spec fails otherwise.
- The spec is `services/backend/src/domain/usecase/machine/machine-scoped-tables.spec.ts`; it also proves every `(table, index)` descriptor pair exists at runtime.
- Registry cost is `1` for small rows and `15` for rows that can be hundreds of KB (blobs, shards, diffs, file content, command runs). The batch stops before the budget is exhausted and reschedules.
- Host battery and AC state live in `chatroom_machineHostPower`, one row per machine. It is registered in `MACHINE_SCOPED_TABLES` and in `MACHINE_PROJECTION_TABLES`, so machine deletion removes the row in the delete transaction.
- Workspaces are soft-detached (`removedAt`), never hard-deleted. Chatrooms, messages and participants are preserved.
- See [chatroom transfer registry](./chatroom-transfer-registry.md).
- The 90-day path is the same path: there is no second machine-cascade implementation.

## Project roots and the repository ledger are lazy

- Project roots are built. They live in `chatroom_machineProjectRoots` (registered in
  `MACHINE_SCOPED_TABLES` at `services/backend/src/domain/usecase/machine/machine-scoped-tables.ts`),
  are exposed by `api.machineProjectRoots.list/add/remove`, and are managed from the Machines tab's
  expanded card. Roots are user intent stored in Convex (at most `MAX_PROJECT_ROOTS`, 20 per machine).
  `add` enqueues at most one coalesced `daemon.syncProjectRoots` nudge and requires the machine online,
  while `remove` works offline.
- The daemon-local repository ledger is built in the CLI: one ledger service per daemon process
  (`packages/cli/src/daemon/domain/usecase/repository-ledger-service.ts`), refreshed on daemon boot and on the
  `daemon.syncProjectRoots` nudge. It is backed by the atomic local store
  (`packages/cli/src/daemon/infrastructure/local/repository-ledger-store.ts`). The ledger is never
  uploaded autonomously.
- Built: the on-demand ledger snapshot (request row, chunked pages, 10-min snapshot TTL, 5-min
  cleanup cron) and bulk chatroom create (`chatrooms.createManyWithWorkspace`). See
  [repository ledger feature note](../../docs/features/repository-ledger.md).
- Built: the Repositories section UI and its webapp hooks (`useRepositoryLedger`,
  `useBulkCreateChatrooms`).
- No always-on daemon subscription is added for roots or ledger state; see
  [daemon request lifecycle](/architecture/daemon-request-lifecycle.md) and
  [bandwidth at rest across projects](/architecture/bandwidth-at-rest-scaling.md).

## Repository ledger snapshot and bulk create

- Snapshots are request/response and transient. They are never a durable synced table.
- Bulk create has one creation path (`createChatroomWithWorkspace`). The UI must not add a parallel one.
- `invalidPathCount` means "entries the snapshot omits" and is read from the request row.
- Ledger tables are in `MACHINE_SCOPED_TABLES`, so a machine delete purges them.

## Command-nudge pattern

- To tell a daemon that machine state changed, enqueue one coalesced inbox command with `enqueueMachineCommand` (`services/backend/src/domain/usecase/machine/enqueue-machine-command.ts`).
- Check for a pending `chatroom_machineCommandInbox` row of the same command type first and skip the enqueue when one exists. The daemon fetches current state when it handles the command, so one pending nudge covers later edits.
- No new daemon subscriptions for machine-level notifications.

## Per-row action area (webapp extension point)

- The Machines tab is built at `apps/webapp/src/app/app/machines/` (feature code in
  `apps/webapp/src/modules/chatroom/features/machines/`). Each card has a header action area
  (`MachineActionsMenu`, fed by descriptors in `machineActions.ts`) and an expandable body. Project
  roots is the first body section and mounts only while the card is expanded.
- Future machine-level actions plug into that per-row area and must reuse the backend invariants above. These are the owner check, an offline guard where the action mutates a live daemon, and registry registration for any new machine-keyed data.

## Workspace binding

- A chatroom has one active workspace (`MAX_ACTIVE_WORKSPACES_PER_CHATROOM = 1`).
  `workspaces.switchWorkspace` is the only rebind path; `registerWorkspace` refuses a second distinct
  active workspace with `WORKSPACE_ALREADY_BOUND`.
- The webapp switch flow lives in
  `apps/webapp/src/modules/chatroom/features/switch-workspace/`. It reuses the setup chooser and
  routes the setup checklist's Back path through the same flow once a workspace exists.

## Architecture references

- [Daemon request lifecycle](/architecture/daemon-request-lifecycle.md)
- [Bandwidth at rest across projects](/architecture/bandwidth-at-rest-scaling.md)
- Cleanup inventory: [docs/cleanup-policies.md](../../docs/cleanup-policies.md)
