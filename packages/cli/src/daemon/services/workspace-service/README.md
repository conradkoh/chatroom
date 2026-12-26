# Workspace service

`WorkspaceService` is the sole owner of per-directory git monitoring and of the daemon → Convex
workspace state. It reads git once when a directory joins membership, and for each active workspace
it watches git, recomputes the changed units, and hands them to the `workspace-state` outbox. No
other code enqueues workspace-state units. On-demand git reads, such as the git request handlers, are
not monitoring.

Paths are relative to this directory, except paths that start with `packages/` or `services/`, which
are repo-root paths.

## Wiring and lifecycle

- **Built** in `initDaemonEffect` (`packages/cli/src/daemon/entry/init-daemon.ts`) through
  `assembleDaemonSessionInit` and `createWorkspaceSync`. The service gets a `WorkspaceMembershipSource`
  over the daemon's Convex WebSocket client, and a `WorkspaceAgentPresenceSource` over the agent process
  manager (`listWorkspacePresences` and `subscribeAgentPresenceChanged`). It also gets a `WorkspaceServiceOutbox`
  adapter over the `workspace-state` outbox registry.
- **Started** in `packages/cli/src/daemon/entry/daemon-runtime.ts` after the task inbox starts. The
  agent process manager's liveness sweep starts just before the service (see Liveness below).
- **Stopped** in `stopWorkers` (`packages/cli/src/daemon/entry/daemon-runtime.ts`). The subscriptions
  and the task inbox stop first. Then:
  1. The liveness sweep stops (`livenessSweepOwner.stopLivenessSweep()`).
  2. `workspaceServiceHandle.stopAll()`: unsubscribes from membership and presence, stops every monitor,
     stops the file tree, and stops the remote queue. Each step waits for in-flight work. A file-tree
     stop failure is logged, and the remote queue still stops.
  3. `workspaceStateOutbox.flushNow()`, bounded by `shutdownFlushTimeoutMs`
     (`DEFAULT_WORKSPACE_SYNC_POLICY.outbox`). A flush that has not settled when the bound expires is
     abandoned, and shutdown continues.
  4. `workspaceStateOutbox.stopAll()`.

  Monitors stop before the flush, so no unit is enqueued after the final flush. Unsubscribing runs
  first, so no new membership or presence input arrives while the monitors stop.

Membership follows the registered-directory snapshot from `listRegisteredWorkingDirsForMachine`. A
removed directory leaves the monitor map before any `await`, so `isRegistered` is false at once. An
added directory runs one initial local recompute (see Activity). A re-added directory never shares
state with the old monitor (`service/workspace-service.ts`). Once retired, a monitor cannot enqueue
units or schedule remote polls. After `stopKeys(workingDir)` the outbox gets no more writes for that
directory (`service/workspace-service.ts`, `createEntry`).

## Modules

| Path                                                              | Role                                                                                                                                                                      |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index.ts`                                                        | Public exports: `createWorkspaceService`, the presence source type, and `DEFAULT_WORKSPACE_SYNC_POLICY`.                                                                  |
| `service/workspace-service.ts`                                    | Membership map, membership-add initial sync, activity reconciliation from agent presence, `refresh`, `stopAll`, and the root snapshot reader (`probeRootSnapshotReader`). |
| `service/workspace-monitor.ts`                                    | One monitor per directory: probe loop, initial sync, local recompute, remote polls, hash dedup, and the active/idle transitions (`setActivity`).                          |
| `service/workspace-file-tree-host.ts`                             | Per-directory file-tree coordinators (`ensure`, `stop`, `disable`, `oneShot`, `stopAll`) and their outbox registries.                                                     |
| `service/local-recompute-scheduler.ts`                            | Trailing-debounced local recomputes with a max wait.                                                                                                                      |
| `service/remote-poll-queue.ts`                                    | One global serial queue for remote polls, with a per-workspace minimum gap.                                                                                               |
| `service/remote-cadence.ts`                                       | Pure remote poll delay and the stale-result guard (I4).                                                                                                                   |
| `packages/cli/src/daemon/domain/usecase/workspace-activity.ts`    | Pure `activeWorkingDirs` (present agents to directories) and `diffMembership`.                                                                                            |
| `packages/cli/src/daemon/domain/usecase/workspace-state-unit.ts`  | Local unit kinds, canonical ordering, and `canonicalWorkspaceUnitText`.                                                                                                   |
| `packages/cli/src/daemon/domain/usecase/workspace-sync-policy.ts` | `DEFAULT_WORKSPACE_SYNC_POLICY` and `resolveWorkspaceSyncPolicy`.                                                                                                         |
| `infrastructure/workspace-git-probe.ts`                           | Single `git status` poll per monitor; `diffProbeSnapshots` decides what changed; `toRootChangeSourceSnapshot` projects a snapshot for the root reader.                    |
| `infrastructure/workspace-unit-hash.ts`                           | SHA-1 digest of a unit's canonical text; the monitor dedupes units by this hash.                                                                                          |
| `infrastructure/local-unit-collector.ts`                          | Reads local units. Does not throw on git failures.                                                                                                                        |
| `infrastructure/remote-unit-collector.ts`                         | Reads pull requests and checks through `gh`.                                                                                                                              |

## Units and outbox keys

A unit is one kind of workspace state. Each (working directory, kind) pair is one outbox key,
encoded by `encodeWorkspaceStateKey`. The eight kinds are:

| Kind            | Source        | Notes                                                     |
| --------------- | ------------- | --------------------------------------------------------- |
| `head`          | local         | Always collected. It is the base of every local unit set. |
| `worktree`      | local         | Changed files.                                            |
| `upstream`      | local         | Remote tracking.                                          |
| `remotes`       | local         | Always read for `hasRemote`. Emitted only when requested. |
| `recentCommits` | local         |                                                           |
| `commands`      | local         | Collected even outside a git repo.                        |
| `pullRequests`  | remote (`gh`) |                                                           |
| `checks`        | remote (`gh`) |                                                           |

Local kinds come from `LOCAL_KINDS`. The remote kinds are `pullRequests` and `checks`.

A unit is enqueued only when its hash differs from the last hash the monitor emitted for its kind. `refresh`
clears the hashes (`service/workspace-monitor.ts`, `emit`).

## Activity

A member directory is **active** while the daemon holds at least one present agent in it. The agent
process manager publishes presence (`listWorkspacePresences`) and notifies on each change. Only active
workspaces get ongoing automatic sync. A newly added member runs one local recompute before the
active/idle rule applies (see Membership add below). Membership and presence can arrive in either
order. A presence for a directory that is not a member creates no monitor. The same active-agent rule
decides the chatroom "running" flag in the backend (`hasActiveChatroomAgent`, `packages/shared`).

- **Membership add**: a new member runs one local recompute of every local kind (`initialSync`). It
  neither arms the probe loop nor schedules a remote poll, so an idle member still does no ongoing
  sync. The snapshot makes a host-registered workspace, such as an ephemeral child copy, publish its
  branch and changed files before any agent starts there. A member added while an agent is present
  skips this step, because its tier-up already runs the same recompute. The snapshot is change-driven
  like every other recompute, so I5 applies: the backend writes only units that differ from their
  stored rows.
- **Active**: the probe loop runs, and remote polls follow `nextRemotePollDelayMs` (pending-checks,
  hot, or idle cadence).
- **Idle**: the probe loop stops, and pending local recomputes and queued remote polls are cancelled.
  Hashes are kept, so a unit that is unchanged when the workspace returns is not sent again. The
  monitor stays registered, so `isRegistered` is true. `refresh` still works: it recomputes every
  local unit and runs one remote poll. A remote poll already in flight finishes, and it does not
  reschedule while idle, except for the immediate retry after a stale result (I4). The root file-tree
  read is not a monitor loop, so idle does not stop it (see Root file-tree read).
- **Idle → active** runs a full local recompute of every local kind (`tierUp`). It then schedules an
  immediate remote poll, and arms the probe unless the recompute found no git repo.
- **Active → idle** runs a final flush. It cancels pending local and remote work and runs one full local
  recompute (hash-deduped, so an unchanged state sends nothing). It schedules one remote poll that does
  not reschedule.

Each transition is logged as `[workspace-service] <directory> active` or `... idle`. Activity is
level-triggered. Each presence signal re-reads the full snapshot, and signals in one tick coalesce into
one reconcile, so no counter can drift.

## Liveness and stopping agents

Presence is only as current as the agent process manager's slots. The manager publishes presence on
each slot transition and filters dead pids on every read. A running agent whose process has died
stops counting as present. The liveness sweep (in the agent process service) then clears the slot, so the
backend reflects the death. A stop whose harness call never resolves is cleared by the same sweep once
`STOPPING_TIMEOUT_MS` has elapsed. The details, and the exactly-once rule for the `exited` fact, are in
[the agent process service README](../agent-process-service/README.md).

## Triggers

1. **Membership add.** A directory that joins membership runs one local recompute of every local
   kind, even while idle. It arms no probe and schedules no remote poll. A member added with a present
   agent runs its tier-up recompute instead, not both.
2. **Probe fingerprint change.** The probe runs every `probeIntervalMs` while active. `diffProbeSnapshots`
   maps the change to local kinds. A HEAD move recomputes every local kind. An upstream move or a
   HEAD move also triggers a remote poll.
3. **`refresh`** from `daemon.gitRefresh` (`packages/cli/src/daemon/domain/usecase/handle-machine-command.ts`). It clears all hashes,
   recomputes every local kind, and schedules a remote poll.
4. **GIT_PUSH local actions** (`git-pull`, `git-push`, `git-sync`, `git-discard-all`) that succeed.
   These call `refresh` with reason `local-action`.
5. **PR actions** (`packages/cli/src/daemon/entry/workspace-git/git-subscription.ts`). After a PR action, the service is asked to
   `refresh` the directory.

Registered working directories from the Convex subscription decide membership. Agent presence decides
activity. A membership add and an idle → active change each run a full recompute (see Activity). At most one remote poll is in flight across all workspaces. Each
workspace has its own timer, so scheduling one never delays another (`service/remote-poll-queue.ts`).

`refresh` failures are handled at the call site: `packages/cli/src/daemon/domain/usecase/refresh-workspace.ts` logs them and the command
still completes. The monitor's serial chain logs its own internal errors (I6).

## Root file-tree read

The file-tree coordinator for a workspace root gets its root HEAD and status from the reader that
`probeRootSnapshotReader` builds (`service/workspace-service.ts`). The coordinator's change source
(`packages/cli/src/infrastructure/services/workspace/git-workspace-change-source.ts`) calls that reader
once per tick for the root node.

- **Shared probe.** The reader reads the monitor's probe. A snapshot up to `probeIntervalMs` old is
  reused, and an older one is re-read. The monitor tick and the root poll therefore share one `git status`.
- **Rename limit.** `readGitRenameLimit` runs `git config`. Its result is cached for 10 probe intervals
  (30s at the default policy). A `status.renameLimit` or `diff.renameLimit` change reaches the root
  projection within that window.
- **Declined ticks.** The reader resolves `undefined` for a tick whose projection cannot be proven equal
  to v1. Examples are a pathspec with glob or magic syntax, a rename or copy in the snapshot, or a rename limit that
  may skip rename detection. The change source then reads git directly for that tick, which is v1.
- **No monitor.** A directory with no monitor resolves `undefined`, so its coordinator reads v1 for its
  whole lifetime. The reader is resolved once per coordinator start.
- **Parity.** Each projection equals v1 as of the snapshot's read time. It can therefore lag the working
  tree by up to one probe interval. A probe or config failure rejects the tick, and the change source
  reports it through `onError`.

The constraints are documented on `probeRootSnapshotReader` and `toRootChangeSourceSnapshot`
(`infrastructure/workspace-git-probe.ts`).

## Known limits

Bounds below are at the default policy (`DEFAULT_WORKSPACE_SYNC_POLICY`).

- **Root file-tree lag.** The root file-tree projection can trail the working tree by up to one
  `probeIntervalMs` (3s). The cache is not shortened to close this gap.
- **Rename-limit window.** A `status.renameLimit` or `diff.renameLimit` change reaches the root
  projection within 10 probe intervals (30s). Both are explained under [Root file-tree read](#root-file-tree-read).
- **Hung stop on a dead agent.** A stop whose harness call never resolves
  is cleared by the liveness sweep for a process that has died, once `STOPPING_TIMEOUT_MS` (30s) has elapsed. The sweep runs every
  10s, so the UI may show the agent online for up to about 40s after the hung stop began.
- **Daemon offline.** While the daemon process is not running, the UI keeps the last statuses it received.
  When the daemon starts again, `initDaemonEffect` queues a `cleared_all_pids` lifecycle fact to clear stale pids.
- **Per-document invalidation.** Git state is stored as one row per unit kind per machine and working
  directory (the six per-unit tables). A change to any unit row therefore re-runs `getWorkspaceGitState`
  for every subscriber of that directory.

## Policy

All intervals come from `DEFAULT_WORKSPACE_SYNC_POLICY` in `packages/cli/src/daemon/domain/usecase/workspace-sync-policy.ts`.
There are no environment variables, config files, or CLI options for these values. Tests build
partial overrides with `resolveWorkspaceSyncPolicy`. Production does not call it.

`probeIntervalMs` also bounds how old a snapshot the root file-tree read may reuse, and it sets the
rename-limit cache at ten times that value.

## Invariants

The labels below are the architect's design invariants. The source cites I4 and I6 by the same labels.

- **I1: One in-flight send per key, always the latest state.** Per (workingDir, kind) there is at most
  one in-flight send, and it always carries the latest state. (`packages/cli/src/daemon/infrastructure/outbox/lib/coalescing-state-outbox.ts`,
  `createCoalescingStateOutbox`)
- **I2: Serialized per workingDir.** Per workingDir, sends are serialized in enqueue order by the send
  adapter's chain. Initial snapshots enqueue head first. (`packages/cli/src/daemon/infrastructure/outbox/workspace-state-send.ts`,
  `runInWorkingDirChain`; head-first order in `infrastructure/local-unit-collector.ts`, `collectLocalUnits`)
- **I3: Only head defines `status`.** Units other than head never store `status`. `patchWorkspaceGitState`
  no longer inserts a default `status: 'available'` for a non-head unit. A non-head row without a head row
  is stored but invisible, so the view stays `loading` until head arrives. The daemon only emits non-head
  git units after a head `available` in the same recompute. (`infrastructure/local-unit-collector.ts`,
  `collectLocalUnits`; `services/backend/src/domain/usecase/workspace/workspace-git-unit-rows.ts`,
  `writeUnitRow`; `services/backend/src/domain/usecase/workspace/patch-workspace-git-state.ts`,
  `patchWorkspaceGitState`)
- **I4: Remote results are checked before they apply.** A remote result is applied only when the branch
  and oid match the values captured at poll start (stale guard). Otherwise it is dropped and the poll runs
  again at once. (`service/remote-cadence.ts`, `isRemoteResultCurrent`)
- **I5: No write without a change.** The backend writes nothing when the unit is unchanged and nothing for
  inactive workspaces. The comparison is against the unit's own row, not the legacy blob.
  (`services/backend/src/domain/usecase/workspace/patch-workspace-git-state.ts`,
  `patchWorkspaceGitState`: the `unchanged` and `workspace_inactive` results)
- **I6: One serial chain per monitor.** All monitor state transitions (local recompute, remote apply, activity
  change, refresh, stop) run on one per-monitor serial promise chain. An error is logged and never breaks
  the chain. (`service/workspace-monitor.ts`, `serial`)

Known gap against I6: `stop` does not enter the chain. It sets `stopped` synchronously, so queued tasks
skip their bodies, and then awaits the chain to drain. This gap is not yet closed.

## Failure handling

- A failed probe read is logged. After `probeFailureThreshold` failures, HEAD is re-read once and the
  probe backs off up to `probeMaxBackoffMs`.
- A failed remote read keeps the last published values. A failed `gh` read is `ok: false` for the
  whole remote result, so nothing is published from it. Remote failures back off up to
  `errorBackoffMaxMs`.
- A membership snapshot that is not an array of strings is ignored as a whole, and the previous membership
  is kept (`inbound/state-feed/workspace-membership-feed.ts`).
- A failed presence read is logged, and every directory keeps its current activity
  (`service/workspace-service.ts`, `readActiveWorkingDirs`).
