# Inbound layer (daemon module)

Convex inbound sources. **No business logic.**

One inbound source owns one Convex watch and calls one injected handler. The
source is the server equivalent. The handler is the use case equivalent.
Pending-row sources normalize Convex row payloads and call the injected drain;
they do not map payloads to an event union.

## Placement rule

Use `inbound/` when the code owns one Convex watch, claim/lease/ack, pending-row nudge, normalization, dedup, or ordering.

## Source kinds

| Folder           | Trigger                  | Delivery                          |
| ---------------- | ------------------------ | --------------------------------- |
| `state-feed/`    | Level-triggered snapshot | Snapshot gate, synchronous notify |
| `command-inbox/` | Edge-triggered nudge     | Claim, lease, ack, per-key tails  |
| `pending-rows/`  | Nudge then drain         | Per-row snapshot dedup            |

Keep the delivery semantics of each kind explicit.

### State feeds

Each feed in `state-feed/` owns one Convex watch and publishes accepted snapshots on a
notification channel. `entry/` builds the port and injects the consumer.

| Feed (in `state-feed/`)        | Convex query                                         | Consumer                          |
| ------------------------------ | ---------------------------------------------------- | --------------------------------- |
| `workspace-membership-feed.ts` | `api.workspaces.listRegisteredWorkingDirsForMachine` | `WorkspaceService`, `git-request` |
| `log-observer-feed.ts`         | `api.daemon.commands.listRunsWithLogObservers`       | `entry/` log-observer handler     |

- One watch serves one query. `workspace-membership-feed.ts` is the only watch for its query, and
  both `WorkspaceService` and `pending-rows/git-request.ts` subscribe that same feed instance.
- A listener that subscribes to `workspace-membership-feed.ts` after the first snapshot receives
  the current membership at once, so a later service still sees it.
- A rejected payload keeps the prior state and logs one warning.

### Machine action stream

`action-stream/` owns the per-machine ordered action stream. The consumer holds one durable
`appliedSeq` cursor in `inboxes.sqlite` and accepts every entry kind in `seq` order.

#### Clean-architecture split

The stream now has three layers:

| Layer                                    | File                                                                 | Responsibility                                                                                                           |
| ---------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| **Domain entities** (`domain/entities/`) | `machine-action-stream.ts`                                           | Stream entry kinds (`agent_config`, `agent_command`, `task_change`), cursor/head/page values, and pure cursor validation |
|                                          | `machine-action-stream-ports.ts`                                     | Dependency-inversion ports: Convex gateway, entry applier, cursor store, head feed, runtime timers/logger                |
|                                          | `machine-action-scoped-queue.ts`                                     | Scope/lane values, queued/dead-letter entries, persisted scope state, queue store port, dispatcher diagnostics           |
| **Use cases** (`domain/usecase/`)        | `sync-machine-action-stream.ts`                                      | Owns the durable cursor: sync to head, reset/rebind, apply planned steps, acknowledge, retry                             |
|                                          | `plan-machine-action-stream-page.ts`                                 | Pure page planning into lane-run and barrier steps, stopping at sequence gaps                                            |
|                                          | `classify-machine-action-scope.ts`                                   | Pure policy mapping an entry to its chatroom/workspace/machine scope and slot lane                                       |
|                                          | `dispatch-scoped-machine-actions.ts`                                 | Durable per-scope dispatcher: lane/barrier scheduling, retries, timeouts, dead letters                                   |
|                                          | `apply-machine-action-stream-entry.ts`                               | Routes an accepted entry kind to config, command, or task handlers                                                       |
|                                          | `apply-task-change-stream-entry.ts`                                  | Applies ordered task changes and ignores the daemon's own projection echo                                                |
| **Adapters**                             | `inbound/action-stream/convex-machine-action-stream-gateway.ts`      | Convex reads/acknowledge implementation of the gateway port                                                              |
|                                          | `inbound/action-stream/machine-action-stream-feed.ts`                | Convex `getHead` watch implementing the head-feed port                                                                   |
|                                          | `infrastructure/repository/inbox-state/scoped-action-queue-store.ts` | SQLite/zod codec for accepted seq and per-scope queues                                                                   |
|                                          | `infrastructure/runtime/node-machine-action-runtime.ts`              | Node timers, microtasks, clock, and logger for the runtime port                                                          |

`entry/daemon-session.ts` is the composition root that injects these adapters into the use cases.

- The feed publishes only the head and never a snapshot payload.
- A bound-consistent feed head replaces the per-sync head read when `seq >= cursor`.
- A feed head at the cursor skips the page read and keeps acknowledgement retry.
- A gap in `seq` waits. An entry at or below the cursor is a no-op.
- The cursor advances only after the entry is durably accepted into the scoped queue (or a
  synchronous projection completes). Handlers never run inside the stream cursor path.
- Chatroom entries are isolated by `chatroomId`. Within a room, config and ordinary start
  entries use per-slot lanes, while stops, restarts, wakes, team switches, and task changes are
  ordered room barriers. Workspace and machine entries use their own scopes.
- Failed handlers retry with backoff; exhausted entries move to a bounded per-scope dead-letter
  list, so a poison entry or hung handler stalls only its scope, never the stream cursor.
- Configuration is a synchronous durable projection during ingest so config readiness cannot
  lag the stream cursor. Task changes stay ordered room entries.
- Task changes arrive in `seq` order. `daemon.taskStatus.listActive` is a bounded snapshot reconcile source for the task store (boot, agent start, periodic safety net, stream reset, and rejected projections), never a daemon watch.

### Pending-row sources

Each source in `pending-rows/` owns one row watch and calls an injected handler:

- Most sources take `PendingRowHandler` (`() => Promise<void>`). The handler drains the pending rows for that watch.
- `pending-rows/command-run.ts` takes a typed signal handler (`CommandRunUpdatedSignal`) and forwards `command-run.updated` to the command slot.
- `pending-rows/folder-browse.ts` takes a typed rows handler (`FolderBrowsePendingHandler`) and hands each accepted snapshot of pending rows to the handler built in `entry/`.

Per-row snapshot dedup for the file request sources lives in `core/pending-row-dedup.ts`. `entry/inbound-registry.ts` starts the sources and wires each one to its composition-root slot.

| Source (in `pending-rows/`)    | Legacy direction                                  | Status |
| ------------------------------ | ------------------------------------------------- | ------ |
| `command-run.ts`               | `daemon-start/` command run feeds                 | done   |
| `agentic-query-session.ts`     | `daemon-start/agentic-query/`                     | done   |
| `agentic-query-prompt.ts`      | `daemon-start/agentic-query/prompt-subscriber.ts` | done   |
| `git-request.ts`               | `daemon-start/git-subscription.ts`                | done   |
| `file-tree-request.ts`         | `daemon-start/file-tree-subscription.ts`          | done   |
| `file-tree-release-request.ts` | release head watch                                | done   |
| `file-content-request.ts`      | `daemon-start/file-content-subscription.ts`       | done   |
| `file-write-request.ts`        | `daemon-start/file-write-subscription.ts`         | done   |
| `folder-browse.ts`             | `entry/folder-browse/start-folder-browse.ts`      | done   |

- Do not put business decisions or outbound mutations in a pending-row source. Use `domain/usecase/` and `infrastructure/convex/publishers/`.
- Do not add a module-level handler registry. Inject the handler or a composition-root slot.

## Shared contract

One vocabulary lives in `inbound/contract.ts` (the slot interface lives in `inbound/handler-slot.ts`):

- `InboundHandler<TInput>` — one flat handler with its dependencies injected.
- `StateFeedHandler<TState>` — synchronous; the source never awaits it.
- `CommandHandler<TCommand>` — awaited; a rejection leaves the claim unacknowledged.
- `PendingRowHandler` — drained by a pending-row source; no transport arguments.
- `InboundSourceHandle` — the stop handle of one running source.
- `InboundReadiness` — the readiness port for sources that must wait for a handler.
- `InboundSourceDeps` — `wsClient`, `sessionId` (plain string), and `machineId` for a source factory.
- `InboundHandlerSlot<TInput>` — the composition-root-owned handler slot.

## Rules

- Inject the handler from the composition root. Do not add module-level handler variables.
- Give the handler only the typed input. Do not pass `wsClient`, `api`, claim, ack, lease, or ordering helpers.
- Do not add a generic `InboundSource` base class or optional claim/ack hooks.
- Do not hide claim, lease, ack, ordering, readiness, timeout, retry, or snapshot gate in shared code.
- Keep the state-feed hot path as parse, snapshot gate, then synchronous publish.
- Do not do `await`, queries, mutations, timers, or service work on the state-feed hot path.
- Do not put policy in a source. Call the injected handler.

## Dependency rules

- May import `domain/entities/` (normalization types), Convex transport (`api.js`, `convex/*`), and `packages/cli/src/infrastructure/mappers/`.
- Must not import `domain/usecase/`, `infrastructure/`, `services/`, `entry/`, or a bounded slice.
- `services/` may import the `state-feed/` port and notification types.
- `entry/` may construct sources and inject handlers.

## Guards

- Every production watch lives in this folder. `entry/inbound-registry.duplicate-guard.test.ts` asserts one source per query and no watch outside `inbound/`.
