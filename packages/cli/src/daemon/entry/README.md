# Entry layer (daemon module)

Composition root — wiring only. **No business logic.**

## Task discovery

TaskService owns native task delivery composition. Entry only calls that facade as composition wiring.

Task inbox startup is composed in `entry/task-inbox-runtime.ts` and registers active workspace rooms with the task service. Workspace membership and workspace-scoped watchers are initialized from the daemon's startup reconcile.

## Belongs here

| File                     | Role                                                                                                |
| ------------------------ | --------------------------------------------------------------------------------------------------- |
| `start-daemon.ts`        | **`startDaemon`** — composition root (persistence, local-web, subscribers, daemon runtime)          |
| `startup-progress.ts`    | **`createDaemonStartupProgress`** — one timestamped entry per startup phase, plus command readiness |
| `daemon-runtime.ts`      | Heartbeat, worker init, inbound registry handlers, shutdown/signals (replaces command loop)         |
| `command-dispatch.ts`    | Command event dispatch + dedup tracker                                                              |
| `init-daemon.ts`         | Auth, Convex client, machine registration, harness registry init                                    |
| `persistence-path.ts`    | Resolve `~/.chatroom/daemon/<machineId>/events.sqlite`                                              |
| `default-router-deps.ts` | Router hooks for all bounded contexts (assigned task, harness, command, file, git, enhancer, …)     |
| `event-router.ts`        | `InboundEvent` → use case dispatch                                                                  |
| `subscriber-registry.ts` | Start/stop all Convex inbound sources; receives the command handler slot                            |
| `publisher-registry.ts`  | Route `OutboundEvent` → publishers; appends to persistence; fans `harness.stream` to `streamHub`    |
| `deps.ts`                | Dependency bag for use cases (publishers, persistence, streamHub)                                   |
| `bridge/`                | Adapters from the daemon session to domain ports. Argument mapping only, no logic                   |

Command handlers are acked when they return. They run on the machine command chain (`MACHINE_COMMAND_KEY`) or a per-agent chain, see `inbound/command-inbox/machine-command-inbox.ts`. The subscriber claims pending commands with `claimNextBatch`, in batches of `MACHINE_COMMAND_CLAIM_BATCH_SIZE` rows, and enqueues them in claim order on those chains. Long work, for example `daemon.gitClone`, must start a domain use case without awaiting it, and that use case owns its own dedup. `daemon.pickFolder` is retired: it maps to a no-op handler that logs and acknowledges the event. So a stale inbox row cannot open a dialog or call the backend. Folder browsing now uses the `folderBrowse.daemonPending` pending-row subscription instead of a command.

## Command handler slot

`start-daemon.ts` owns one `InboundHandlerSlot<CommandInboundEvent>`. It passes the
slot to `startAllSubscribers`, to `createDefaultEventRouterDeps`, and to
`createDaemonRuntime`. The command inbox source reads `slot.readiness` and
calls `slot.dispatch`. The runtime sets the handler after `onNativeDeliveryReady`
and clears it before it stops the task inbox and services. No module-level
handler slot exists.

## Startup progress

`start-daemon.ts` creates the startup progress recorder and passes it to `initDaemon` and the daemon
runtime. Each startup step records one entry with source `daemon.startup`, `machineId` metadata, and
no `chatroomId`, so it appears only in daemon-scoped `chatroom logs` output. A phase records one entry;
a repeated phase is ignored. The last entry is `command-ready`, recorded after the command handler
registers. `start-daemon.startup-log.test.ts` holds the phase order.

## Does not belong here

| Kind          | Home instead             |
| ------------- | ------------------------ |
| Orchestration | `domain/usecase/`        |
| Convex I/O    | `infrastructure/convex/` |
