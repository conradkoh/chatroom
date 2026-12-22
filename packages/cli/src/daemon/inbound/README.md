# Inbound layer (daemon module)

Convex inbound sources. **No business logic.**

One inbound source owns one Convex watch and calls one injected handler. The
source is the server equivalent. The handler is the use case equivalent.

## Placement rule

Use `inbound/` when the code owns one Convex watch, claim/lease/ack, pending-row nudge, normalization, dedup, or ordering.

## Source kinds

| Folder           | Trigger                  | Delivery                          |
| ---------------- | ------------------------ | --------------------------------- |
| `state-feed/`    | Level-triggered snapshot | Snapshot gate, synchronous notify |
| `command-inbox/` | Edge-triggered nudge     | Claim, lease, ack, per-key tails  |
| `pending-rows/`  | Nudge then drain         | Per-row snapshot dedup            |

Keep the delivery semantics of each kind explicit.

## Shared contract

One vocabulary lives in `inbound/contract.ts`:

- `InboundHandler<TInput>` — one flat handler with its dependencies injected.
- `StateFeedHandler<TState>` — synchronous; the source never awaits it.
- `CommandHandler<TCommand>` — awaited; a rejection leaves the claim unacknowledged.
- `PendingRowHandler` — drained by a pending-row source; no transport arguments (added in P1).
- `InboundSourceHandle` — the stop handle of one running source.
- `InboundReadiness` — the readiness port for sources that must wait for a handler.
- `InboundSourceDeps` — `wsClient`, `sessionId`, and `machineId` for a source factory.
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

## Pending phases

- P1 unifies the contract vocabulary: `PendingRowHandler`, `InboundSourceDeps`, `InboundReadiness`, and the `[inbound:<name>]` log prefix.
- P2 moves `infrastructure/convex/subscribers/` into `inbound/pending-rows/`, adds `inbound/core/pending-row-dedup.ts`, and deletes `entry/event-router.ts`, the four inbound bridges, and the single-slot registries.
- P3 moves the agent-config, workspace-membership, and log-observer watches, plus the folder-browse source, into `inbound/`.
