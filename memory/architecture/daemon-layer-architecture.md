---
type: best-practice
title: Daemon layer architecture
description: North-star layers, ownership routing, dependency rules, and phase status for packages/cli/src/daemon. It defines one home for entities, use cases, inbound sources, services, adapters, and composition.
tags: [daemon, cli, architecture, layers, dependency-rules]
status: stable
---

# Daemon layer architecture

`packages/cli/src/daemon/` has five core layers and four bounded slices. Each kind of code has one home. The owning document is [packages/cli/src/daemon/README.md](../../packages/cli/src/daemon/README.md).

## North-star tree

```text
packages/cli/src/daemon/
├── architecture/
│   └── layer-boundaries.test.ts    # dependency table and layer-rule guard
├── domain/
│   ├── entities/                   # pure types, unions, pure helpers
│   └── usecase/                    # stateless orchestration + pure policy; ports co-located
├── action-stream/                  # bounded slice: machine action stream domain/usecases/adapters
├── inbound/                        # Convex inbound sources
│   ├── contract.ts                 # one inbound vocabulary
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
│   └── cli-gateway-service/        # index.ts, service/
├── infrastructure/                 # shared outbound and machine-local adapters
│   ├── convex/publishers/
│   ├── outbox/
│   ├── inbox/
│   ├── repository/                 # SQLite repositories (Drizzle) for reads and writes
│   ├── local/harness/
│   ├── local/process/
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

## Routing rule

| If the code...                                                                                 | Put it in                                 | Example                                                             |
| ---------------------------------------------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------- |
| Defines a pure type, union, value object, or pure helper                                       | `domain/entities/`                        | `AssignedTask`, `ClaimedMachineCommand`                             |
| Orchestrates one operation from ports; no long-lived state                                     | `domain/usecase/`                         | `handleMachineCommand`, `reconcileTaskStatuses`                     |
| Owns one Convex watch, claim/lease/ack, pending-row nudge, normalization, dedup, or ordering   | `inbound/`                                | `machine-command-inbox`, `git-request`, `workspace-membership-feed` |
| Holds long-lived in-memory state or resources with a lifecycle                                 | `services/<name>/`                        | `TaskService`, `AgentWorkManager`, `WorkspaceService`               |
| Adapts an external system or the local machine with no policy, shared by more than one service | `infrastructure/`                         | publishers, SQLite repositories, outbox, harness SDKs, git reader   |
| Adapts an external system or the local machine for one service only                            | `services/<name>/infrastructure/`         | task Convex gateway, git probe                                      |
| Wires objects, injects handlers, owns start/stop order                                         | `entry/`                                  | `start-daemon.ts`, `daemon-runtime.ts`, `inbound-registry.ts`       |
| Is the localhost UI, loopback proxy, or ephemeral workflow                                     | `local-web/`, `ai-gateway/`, `ephemeral/` | outside core layers                                                 |

Create a service only for a long-lived stateful owner with a lifecycle. A stateless workflow goes to `domain/usecase/`. A one-query adapter goes to `infrastructure/` or `services/<name>/infrastructure/`. Do not create `services/<name>/domain/`.

## Dependency table

| Layer              | May import                                                                                                                                                     | Must not import                                                                          |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `domain/entities/` | `domain/entities/`, `@workspace/shared/domain/*`                                                                                                               | any daemon layer, `@workspace/backend`, `api.js`, `convex/*`, `node:*`                   |
| `domain/usecase/`  | `domain/`, `@workspace/shared/domain/*`, `effect` (pure), pure CLI `utils/` helpers (`error-message.ts`, `format-timestamp.ts`)                                | `inbound/`, `infrastructure/`, `services/`, `entry/`, slices, Convex, `api.js`, `node:*` |
| `inbound/`         | `domain/entities/` (types only), Convex transport (`api.js`, `convex/*`), `packages/cli/src/infrastructure/mappers/`                                           | `domain/usecase/`, `infrastructure/`, `services/`, `entry/`, slices                      |
| `infrastructure/`  | `domain/entities/` (types only), Convex transport, Node I/O libraries                                                                                          | `domain/usecase/`, `inbound/`, `services/`, `entry/`, slices                             |
| `services/`        | `domain/`, `inbound/` port and notification types, `infrastructure/`                                                                                           | `entry/`, slices                                                                         |
| `entry/`           | `domain/`, `action-stream/`, `inbound/`, `infrastructure/`, `services/`, slice entry points                                                                    | —                                                                                        |
| `local-web/`       | `entry/` (stream hub, socket handlers), `infrastructure/` (repository, socket), `services/cli-gateway-service` (type), `ai-gateway` (type), `domain/entities/` | —                                                                                        |
| `ai-gateway/`      | own slice, `domain/entities/`, selected `infrastructure/` adapters                                                                                             | `services/`, `entry/`, `inbound/`                                                        |
| `action-stream/`   | own slice, global `domain/entities/`, `inbound/` contract/core, `infrastructure/`, Convex mappers                                                              | `services/`, `entry/`, other slices, core use cases                                      |
| `ephemeral/`       | own slice, `packages/cli/src/infrastructure/`, `api.js`                                                                                                        | core layers                                                                              |

Core layers must not import `local-web/`, `ai-gateway/`, `ephemeral/`, or `action-stream/`. Only `entry/` constructs and starts slices.

## Phase status

This table records the implementation stack for the north star. Each phase keeps behavior unchanged and deletes its old path.

| Phase | Scope                                                                         | Status |
| ----- | ----------------------------------------------------------------------------- | ------ |
| P1    | Unify the inbound contract vocabulary                                         | Done   |
| P2    | Converge pending-row sources and flatten inbound handlers                     | Done   |
| P3    | Move the remaining watches into `inbound/`                                    | Done   |
| P4    | Extract task-service policy to `domain/usecase/`                              | Done   |
| P5    | Extract agent-process policy and split `AgentProcessManager`                  | Done   |
| P6    | Extract workspace, config-registry, and gateway policy                        | Done   |
| P7    | Slim `entry/`: command dispatch, stop orchestration, and dead events          | Done   |
| P8    | Slim `entry/`: models refresh, restart, process I/O, shared types, init split | Done   |
| P9    | Domain purity, architecture guard, and convention docs                        | Done   |
| P10   | SQLite persistence: Drizzle ORM repositories for reads and writes             | Done   |

The mechanical check is `packages/cli/src/daemon/architecture/layer-boundaries.test.ts`. It asserts the dependency table and layer rules for every production file under `daemon/`. `packages/cli/src/daemon/architecture/wire-vocabulary.test.ts` keeps the pure domain harness and reason lists equal to the backend wire values.

## Related records

- [Daemon request lifecycle](/architecture/daemon-request-lifecycle.md) — request rows, machine commands, and the pending-row session.
- [Daemon outbox delivery](/architecture/daemon-outbox-delivery.md) — outbox acknowledgement and recovery.
- [Bandwidth at rest](/architecture/bandwidth-at-rest-scaling.md) — one watch per Convex query.
- [Task-state ownership migration](/architecture/task-state-ownership-migration.md) — daemon owns task-state decisions.
- [Agent stop golden path](/architecture/agent-stop-golden-path.md) — the stop path stays unchanged now that `execute-chatroom-stop-command.ts` lives in `domain/usecase/`.
- [Daemon SQLite Drizzle repository layer](/architecture/daemon-sqlite-repository-layer.md) — one Drizzle repository folder owns each SQLite file.
