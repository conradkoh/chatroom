# Daemon module

Canonical home for all machine daemon code within the CLI.

**Root:** `packages/cli/src/daemon/`

---

## Purpose

The `daemon/` module is the **sole daemon runtime**: `daemon-start/index.ts` delegates to `startDaemon`, which runs persistence, local-web, Convex inbound sources, and `createDaemonRuntime`. Legacy `daemon-start/` retains handlers, drains, and thin re-export shims.

---

## North-star layer tree

```text
packages/cli/src/daemon/
├── README.md                       # north-star tree, routing rule, dependency table
├── architecture/
│   └── layer-boundaries.test.ts    # dependency table and layer-rule guard
├── domain/
│   ├── entities/                   # pure types, unions, pure helpers
│   └── usecase/                    # stateless orchestration + pure policy; ports co-located
├── action-stream/                  # bounded slice: machine action stream domain, use cases, adapters
│   ├── domain/entities/            # ports, scope queue, stream cursor validation
│   ├── domain/usecase/             # sync, plan, classify, dispatch, apply entry
│   └── adapters/                   # Convex gateway/feed, SQLite queue store, Node runtime
├── inbound/                        # Convex inbound sources
│   ├── contract.ts                 # InboundHandler, StateFeedHandler, CommandHandler, PendingRowHandler, InboundSourceHandle, InboundReadiness, InboundSourceDeps
│   ├── handler-slot.ts
│   ├── core/                       # convex-subscription, notification-channel, snapshot-gate, pending-row-dedup, types
│   ├── state-feed/                 # workspace-membership-feed, log-observer-feed
│   ├── command-inbox/              # machine-command-inbox
│   └── pending-rows/               # git-request, command-run, file-*-request, agentic-query-*, folder-browse
├── services/                       # long-lived stateful owners, one folder per service
│   ├── task-service/               # index.ts, service/, infrastructure/
│   ├── agent-process-service/      # index.ts, service/, infrastructure/, composition/
│   ├── workspace-service/          # index.ts, service/, infrastructure/
│   ├── chatroom-workspace-configuration-service/  # index.ts, service/, infrastructure/
│   └── cli-gateway-service/        # index.ts, service/, infrastructure/
├── infrastructure/                 # shared outbound and machine-local adapters
│   ├── convex/publishers/
│   ├── outbox/
│   ├── inbox/
│   ├── repository/                 # SQLite repositories (Drizzle) for reads and writes
│   ├── local/harness/              # harness adapters and gateway routing
│   ├── local/process/              # process spawning and orphan tracking
│   ├── git/
│   ├── event-stream/
│   └── socket/
├── entry/                          # composition root only
│   ├── start-daemon.ts
│   ├── init-daemon.ts
│   ├── daemon-session.ts           # service construction
│   ├── daemon-runtime.ts
│   ├── socket-handlers.ts          # local-web socket event wiring
│   ├── task-inbox-runtime.ts
│   ├── inbound-registry.ts         # start and stop all inbound sources
│   ├── publisher-registry.ts
│   ├── daemon-services.ts
│   ├── daemon-layers.ts
│   ├── daemon-deps.ts
│   ├── daemon-types.ts
│   ├── deps.ts
│   ├── startup-progress.ts
│   ├── persistence-path.ts
│   ├── fleet-ownership.ts
│   ├── bridge/
│   └── testing/
├── local-web/                      # bounded slice: localhost UI + server
├── ai-gateway/                     # bounded slice: loopback proxy
└── ephemeral/                      # bounded slice: ephemeral chatroom workflow
```

The tree is the current state. `architecture/layer-boundaries.test.ts` asserts the dependency table and layer rules. See [the daemon layer architecture record](../../../../memory/architecture/daemon-layer-architecture.md) for the phase history.

---

## Layer ownership routing rule

| If the code...                                                                                 | Put it in                                 | Example                                                                    |
| ---------------------------------------------------------------------------------------------- | ----------------------------------------- | -------------------------------------------------------------------------- |
| Defines a pure type, union, value object, or pure helper                                       | `domain/entities/`                        | `AssignedTask`, `ClaimedMachineCommand`                                    |
| Orchestrates one operation from ports; no long-lived state                                     | `domain/usecase/`                         | `handleMachineCommand`, `fulfillFileWriteRequest`, `reconcileTaskStatuses` |
| Owns one Convex watch, claim/lease/ack, pending-row nudge, normalization, dedup, or ordering   | `inbound/`                                | `machine-command-inbox`, `task-status-feed`, `git-request`                 |
| Holds long-lived in-memory state or resources with a lifecycle                                 | `services/<name>/`                        | `TaskService`, `AgentWorkManager`, `WorkspaceService`                      |
| Adapts an external system or the local machine with no policy, shared by more than one service | `infrastructure/`                         | publishers, SQLite repositories, outbox, harness SDKs, git reader          |
| Adapts an external system or the local machine for one service only                            | `services/<name>/infrastructure/`         | task Convex gateway, git probe                                             |
| Wires objects, injects handlers, owns start/stop order                                         | `entry/`                                  | `start-daemon.ts`, `daemon-runtime.ts`, `inbound-registry.ts`              |
| Is the localhost UI, loopback proxy, or ephemeral workflow                                     | `local-web/`, `ai-gateway/`, `ephemeral/` | outside core layers                                                        |

**Service rule:** create a service only for a long-lived stateful owner with a lifecycle. A stateless workflow goes to `domain/usecase/`. A one-query adapter goes to `infrastructure/` or `services/<name>/infrastructure/`. `services/<name>/domain/` is not allowed.

---

## Dependency rules

| Layer              | May import                                                                                                                                                     | Must not import                                                                          |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `domain/entities/` | `domain/entities/`, `@workspace/shared/domain/*`                                                                                                               | any daemon layer, `@workspace/backend`, `api.js`, `convex/*`, `node:*`                   |
| `domain/usecase/`  | `domain/`, `@workspace/shared/domain/*`, `effect` (pure), pure CLI `utils/` helpers (`error-message.ts`, `format-timestamp.ts`)                                | `inbound/`, `infrastructure/`, `services/`, `entry/`, slices, Convex, `api.js`, `node:*` |
| `inbound/`         | `domain/entities/` (types only), Convex transport (`api.js`, `convex/*`), `packages/cli/src/infrastructure/mappers/`                                           | `domain/usecase/`, `infrastructure/`, `services/`, `entry/`, slices                      |
| `infrastructure/`  | `domain/entities/` (types only), Convex transport, Node I/O libraries                                                                                          | `domain/usecase/`, `inbound/`, `services/`, `entry/`, slices                             |
| `services/`        | `domain/`, `inbound/` port and notification types, `infrastructure/`                                                                                           | `entry/`, slices                                                                         |
| `entry/`           | `domain/`, `action-stream/`, `inbound/`, `infrastructure/`, `services/`, slice entry points                                                                    | —                                                                                        |
| `local-web/`       | `entry/` (stream hub, socket handlers), `infrastructure/` (repository, socket), `services/cli-gateway-service` (type), `ai-gateway` (type), `domain/entities/` | —                                                                                        |
| `ai-gateway/`      | own slice, `domain/entities/`, selected `infrastructure/` adapters (`local/harness` model catalog, `socket` helpers)                                           | `services/`, `entry/`, `inbound/`                                                        |
| `action-stream/`   | own slice, global `domain/entities/` (types/shared applier port), `inbound/` contract/core, `infrastructure/`, Convex transport/mappers                        | `services/`, `entry/`, other slices, core use cases                                      |
| `ephemeral/`       | own slice, `packages/cli/src/infrastructure/`, `api.js`                                                                                                        | core layers                                                                              |

Core layers (`domain`, `inbound`, `infrastructure`, `services`) must not import `local-web/`, `ai-gateway/`, `ephemeral/`, or `action-stream/`. Only `entry/` constructs and starts slices. Action-stream core services interact only through the shared `MachineActionApplier` port in global `domain/entities/`.

`inbound/` must not import `services/` or `entry/`. `entry/` constructs `inbound/` sources and injects their handlers.

The guard test asserts this table for every production file under `daemon/`. It also asserts type-only `domain/entities/` imports from `inbound/` and `infrastructure/`.

---

## Naming rules

| Artifact         | Rule                                                                                                                                          | Example                                                                                                                                                               |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Folders          | lowercase kebab-case; one folder per service or source kind                                                                                   | `task-service/`, `state-feed/`, `pending-rows/`                                                                                                                       |
| Files            | kebab-case; one primary export per file; co-located `*.test.ts`                                                                               | `machine-command-inbox.ts`, `task-status-feed.ts`                                                                                                                     |
| Types            | `PascalCase`; no `I` prefix                                                                                                                   | `TaskStatusFeed`, `ClaimedMachineCommand`                                                                                                                             |
| Factories        | `create<Name>` for objects/ports; `start<Name>` for functions that start work and return a handle                                             | `createTaskStatusFeed`, `startMachineCommandInbox`, `startDaemon`                                                                                                     |
| Inbound contract | one vocabulary in `inbound/contract.ts`                                                                                                       | `InboundHandler<TInput>`, `StateFeedHandler<TState>`, `CommandHandler<TCommand>`, `PendingRowHandler`, `InboundSourceHandle`, `InboundReadiness`, `InboundSourceDeps` |
| Inbound sources  | `inbound/<kind>/<name>.ts`; one watch per source                                                                                              | `inbound/pending-rows/git-request.ts`                                                                                                                                 |
| Use cases        | `domain/usecase/<verb-phrase>.ts`; export `camelCase` function; ports co-located `export interface XxxPort`                                   | `handleMachineCommand`, `reconcileTaskStatuses`                                                                                                                       |
| Services         | `services/<name>/index.ts` is the public boundary; `create<Name>Service`; `<Name>Service` interface                                           | `createTaskService`, `TaskService`                                                                                                                                    |
| Infrastructure   | `create<Name>Gateway` / `create<Name>Repository` / `create<Name>Publisher` / `create<Name>Store`; no `handle*` or `fulfill*`                  | `createConvexNativeTaskDeliveryGateway`                                                                                                                               |
| Entry            | `startDaemon`, `initDaemon`, `createDaemonRuntime`, `startAllInboundSources`, `createPublisherRegistry`; registry files `<layer>-registry.ts` | `entry/inbound-registry.ts`                                                                                                                                           |
| Log prefixes     | `[inbound:<name>]` for sources; service name for services                                                                                     | `[inbound:task-status]`, `[TaskService]`                                                                                                                              |

---

## Convention enforcement

- `architecture/layer-boundaries.test.ts` scans the daemon sources. It asserts the dependency table above, the watch scope rule (watches live only in `inbound/`), the module-level slot rule, the absence of `services/*/domain/`, the domain import rules, and the absence of `handle*`, `fulfill*`, and `process*` feature files in `entry/`. It also proves the scanner reports a forbidden import.
- `architecture/wire-vocabulary.test.ts` keeps the pure domain harness and reason lists equal to the backend wire values.
- `architecture/sql-boundary.test.ts` keeps raw SQL inside repository schema and opener files.
- `architecture/persistence-schema-compatibility.test.ts` proves on-disk SQLite compatibility against frozen pre-refactor DDL databases.
- `entry/inbound-registry.duplicate-guard.test.ts` asserts one watch per Convex query.
- Run `pnpm typecheck`, `pnpm test`, `pnpm lint:fix`, and `pnpm format:fix` for every change.

---

## Entry cutover

`commands/machine/daemon-start/index.ts` → `startDaemon()` in `entry/start-daemon.ts`.

---

## Further reading

- [domain/README.md](./domain/README.md) — domain layer ownership
- [domain/entities/README.md](./domain/entities/README.md) — pure types and helpers
- [domain/usecase/README.md](./domain/usecase/README.md) — use cases and co-located ports
- [inbound/README.md](./inbound/README.md) — inbound sources and handler contract
- [services/README.md](./services/README.md) — per-feature service modules
- [infrastructure/README.md](./infrastructure/README.md) — shared adapters
- [entry/README.md](./entry/README.md) — composition root files
- [ai-gateway/README.md](./ai-gateway/README.md) — local AI Gateway slice boundaries
- [memory/architecture/daemon-layer-architecture.md](../../../../memory/architecture/daemon-layer-architecture.md) — layer decision record and phase status
