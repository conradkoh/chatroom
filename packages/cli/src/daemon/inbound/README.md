# Inbound layer (daemon module)

Convex inbound sources. **No business logic.**

One inbound source owns one Convex watch and calls one injected handler. The
source is the server equivalent. The handler is the use case equivalent.

## Source kinds

| Folder           | Trigger                  | Delivery                          |
| ---------------- | ------------------------ | --------------------------------- |
| `state-feed/`    | Level-triggered snapshot | Snapshot gate, synchronous notify |
| `command-inbox/` | Edge-triggered nudge     | Claim, lease, ack, per-key tails  |
| `pending-rows/`  | Nudge then drain         | Per-row snapshot dedup (later)    |

Keep the delivery semantics of each kind explicit.

## Shared contract

- `InboundHandler<TInput>` — one flat handler with its dependencies injected.
- `StateFeedHandler<TState>` — synchronous; the source never awaits it.
- `CommandHandler<TCommand>` — awaited; a rejection leaves the claim unacknowledged.
- `InboundSourceHandle` — the stop handle of one running source.
- `InboundReadiness` — the readiness port for sources that must wait for a handler.
- `InboundHandlerSlot<TInput>` — the composition-root-owned handler slot.

## Rules

- Inject the handler from the composition root. Do not add module-level handler variables.
- Give the handler only the typed input. Do not pass `wsClient`, `api`, claim, ack, lease, or ordering helpers.
- Do not add a generic `InboundSource` base class or optional claim/ack hooks.
- Do not hide claim, lease, ack, ordering, readiness, timeout, retry, or snapshot gate in shared code.
- Keep the state-feed hot path as parse, snapshot gate, then synchronous publish.
- Do not do `await`, queries, mutations, timers, or service work on the state-feed hot path.

## Dependency rules

- May import `domain/entities/` (normalization types only) and Convex transport.
- Must not import `services/` or `entry/`.
- `services/` may import the `state-feed/` port and notification types.
- `entry/` may construct sources and inject handlers.
