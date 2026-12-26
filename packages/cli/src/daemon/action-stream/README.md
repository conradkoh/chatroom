# Machine action stream slice

Owns the per-machine ordered Convex action stream: durable cursor ingest, scope classification, per-scope durable dispatch, and its Convex/SQLite/Node adapters.

This is a bounded slice with its own domain and use cases. Only `entry/` imports its public boundary (`index.ts`). Core services interact through the shared `MachineActionApplier` port in `daemon/domain/entities/machine-action-stream-ports.ts`.

## Layout

```text
action-stream/
├── index.ts                              # public boundary for entry/
├── domain/
│   ├── entities/
│   │   ├── ports.ts                      # slice ports: gateway, feed, cursor store, runtime
│   │   ├── scope-queue.ts                # scope/lane, queued/dead-letter values, queue store port
│   │   └── stream-cursor.ts              # pure durable-cursor validation
│   └── usecase/
│       ├── sync-machine-action-stream.ts # durable cursor sync, reset/rebind, ack retry
│       ├── plan-machine-action-stream-page.ts # pure page planning: lanes, barriers, gaps
│       ├── classify-machine-action-scope.ts   # pure chatroom/workspace/machine + slot lane policy
│       ├── dispatch-scoped-machine-actions.ts # durable scoped queue, retries, timeouts, dead letters
│       ├── apply-machine-action-stream-entry.ts  # entry-kind router
│       └── apply-task-change-stream-entry.ts     # ordered task-change handler adapter
└── adapters/
    ├── convex-machine-action-stream-gateway.ts   # Convex reads/ack
    ├── machine-action-stream-feed.ts             # Convex getHead watch
    ├── inbox-state-scoped-action-queue-store.ts  # SQLite + Zod queue codec
    └── node-machine-action-runtime.ts            # injected timers, microtasks, clock, logger
```

## Shared kernel in global `domain/entities`

These types are shared by core services and stay outside the slice so services never import a slice:

- `domain/entities/machine-action-stream.ts` — stream entry kinds, cursor/head/page/ack, sync position, task-change origin vocabulary
- `domain/entities/machine-action-stream-ports.ts` — `MachineActionApplier`, implemented by config/task/command stream appliers

## Data flow

1. **Ingest (lightweight):** `sync-machine-action-stream` reads entries after the durable cursor, validates `seq` order, and hands steps to the dispatcher applier.
2. **Accept:** `dispatch-scoped-machine-actions` synchronously applies cheap projections (config) or persists the entry into its scope queue, then advances the accepted sequence. The stream cursor advances and acknowledges as soon as acceptance completes.
3. **Scope dispatch:** each chatroom/workspace/machine scope runs independently. Within a scope, slot lanes run concurrently across lanes and serially per lane; barriers wait for prior work and block later work.
4. **Failure isolation:** failed handlers retry with backoff; exhausted or timed-out entries move to the bounded per-scope dead-letter list so only their scope is affected.

## Dependency rules

- The slice may import its own domain/adapters, global `domain/entities`, `inbound/` contract/core, infrastructure adapters, Convex transport, and mappers.
- The slice must not import `services/`, `entry/`, other slices, or core use cases. Handlers are injected as ports through entry (`daemon-session.ts`).
- Core layers must not import `action-stream/`.
- Convex watches are allowed only in `inbound/` or this slice's `adapters/` (head feed). Adapters contain no orchestration policy.
