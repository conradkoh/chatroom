# Entry layer (daemon module)

Composition root — wiring only. **No business logic.**

## Placement rule

Use `entry/` when the code wires objects, injects handlers, or owns start/stop order. Keep feature orchestration out of `entry/`.

## Belongs here

| File                    | Role                                                                                                |
| ----------------------- | --------------------------------------------------------------------------------------------------- |
| `start-daemon.ts`       | **`startDaemon`** — composition root (persistence, local-web, inbound sources, daemon runtime)      |
| `startup-progress.ts`   | **`createDaemonStartupProgress`** — one timestamped entry per startup phase, plus command readiness |
| `daemon-runtime.ts`     | Heartbeat, worker init, handler slots, shutdown and signals                                         |
| `socket-handlers.ts`    | Socket event registration and handler wiring for the local-web server                               |
| `init-daemon.ts`        | Auth, Convex client, machine registration, harness registry init                                    |
| `daemon-session.ts`     | Service construction: session services, feeds, and outboxes                                         |
| `task-inbox-runtime.ts` | Task inbox startup and active workspace room registration                                           |
| `inbound-registry.ts`   | Start and stop all inbound sources; receives the handler slots and the workspace-membership feed    |
| `publisher-registry.ts` | Route `OutboundEvent` → publishers; append to persistence; fan `harness.stream` to `streamHub`      |
| `persistence-path.ts`   | Resolve `~/.chatroom/daemon/<machineId>/events.sqlite`                                              |
| `daemon-services.ts`    | Service instances for the daemon runtime                                                            |
| `daemon-layers.ts`      | Layer construction                                                                                  |
| `daemon-deps.ts`        | Dependency interfaces for daemon command handlers                                                   |
| `daemon-types.ts`       | Shared daemon types (session init, command types)                                                   |
| `handlers/`             | Runtime glue that stays in `entry/`: ping, startup log, restart cleanup                             |
| `deps.ts`               | Dependency bag for use cases (publishers, persistence, streamHub)                                   |
| `fleet-ownership.ts`    | Main-daemon ownership of the workspace-host daemon: adopt, restart, and stop it                     |
| `bridge/`               | Composition adapters only. Argument mapping, no logic                                               |
| `testing/`              | Test harnesses and mock deps                                                                        |

Command handlers are acked when they return. They run on the machine command chain (`MACHINE_COMMAND_KEY`) or a per-agent chain, see `inbound/command-inbox/machine-command-inbox.ts`. The command inbox source claims pending commands with `claimNextBatch`, in batches of `MACHINE_COMMAND_CLAIM_BATCH_SIZE` rows, and enqueues them in claim order on those chains. Long work, for example `daemon.gitClone`, starts a domain use case without awaiting it, and that use case owns its own dedup. `daemon.pickFolder` is retired: it maps to a no-op handler that logs and acknowledges the event. So a stale inbox row cannot open a dialog or call the backend. Folder browsing uses the `folderBrowse.daemonPending` pending-row subscription instead of a command.

## Handler slots

`start-daemon.ts` owns one `InboundHandlerSlot<CommandInboundEvent>` and the pending-row `InboundHandlerSlot<void>` set. It passes both to `startAllInboundSources` and `createDaemonRuntime`. The command inbox source reads `slot.readiness` and calls `slot.dispatch`. The registry wires each pending-row source to its slot; a source does nothing until the runtime sets the slot handler.

The runtime sets the pending-row slot handlers after their drain handles exist, sets the command handler after `onNativeDeliveryReady`, and clears every slot before it stops the task inbox and services. No module-level handler slot exists.

## Inbound feeds and handlers

`daemon-session.ts` builds each inbox feed once and exposes it on `DaemonSessionInit`. The agent-config
feed goes to `createDaemonRuntime`; the workspace-membership feed goes to `startAllInboundSources`.
Two sources start in `daemon-runtime.ts`: the log-observer feed and the folder-browse source. The
runtime applies observed-run snapshots with `observeCommandRuns` from
`domain/usecase/observe-command-runs.ts` and builds the folder-browse handler in
`entry/folder-browse/start-folder-browse.ts`, then stops both handles on shutdown.

## Command runs and restarts

`createDaemonRuntime` owns the one `ProcessManager` and the one observed-run state for the session.
`entry/bridge/command-run-bridge.ts` builds the command-run deps over them, and the runtime passes the
same deps to `createCommandRunDispatcher`, the force-exit path, and the shutdown path. The runtime also
creates one repository ledger service, one machine backup service, and one restart in-flight registry.
No service or process singleton sits at module level.

## Task discovery

`TaskService` owns native task delivery composition. Entry only calls that facade as composition wiring.

Task inbox startup is composed in `entry/task-inbox-runtime.ts` and registers active workspace rooms with the task service. Workspace membership and workspace-scoped watchers are initialized from the daemon's startup reconcile.

## Startup progress

`start-daemon.ts` creates the startup progress recorder and passes it to `initDaemon` and the daemon runtime. Each startup step records one entry with source `daemon.startup`, `machineId` metadata, and no `chatroomId`, so it appears only in daemon-scoped `chatroom logs` output. A phase records one entry; a repeated phase is ignored. The last entry is `command-ready`, recorded after the command handler registers. `start-daemon.startup-log.test.ts` holds the phase order.

Startup order stays: inbound sources → task inbox → workspace service → agent config → command ready. Shutdown order stays: clear handler slots → stop sources and services → flush outbox.

## Does not belong here

| Kind                                      | Home instead                     |
| ----------------------------------------- | -------------------------------- |
| Orchestration and feature logic           | `domain/usecase/`                |
| Convex I/O                                | `infrastructure/`                |
| Convex inbound sources                    | `inbound/`                       |
| Long-lived state and lifecycle            | `services/`                      |
| Module-level handler slots and singletons | Composition-root-owned instances |

## Dependency rules

- May import `domain/`, `inbound/`, `infrastructure/`, `services/`, and slice entry points.
- Only `entry/` constructs and starts slices.
- Core layers must not import `entry/`.
