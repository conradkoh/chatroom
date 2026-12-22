# Convex transport (daemon)

Shared incremental-sync library for cursor-pinned subscriptions and reconcile snapshots.

## Belongs here

- Thin publisher modules under `publishers/` (`OutboundEvent` → mutations)

Convex inbound watches live in `inbound/`, not here.

## Does not belong here

| Kind                                            | Home instead                                                |
| ----------------------------------------------- | ----------------------------------------------------------- |
| `MessageBuffer`, `subscribe-loop`, feed runtime | `packages/cli/src/infrastructure/incremental-sync/` (reuse) |
| Domain merge rules                              | `domain/usecase/` or legacy consumer snapshots              |
| Working snapshot maps                           | Co-locate with the source or fold into use cases            |

## Shared library

**Do not duplicate** transport primitives. Import from:

`packages/cli/src/infrastructure/incremental-sync/`

See [incremental-sync README](../../../infrastructure/incremental-sync/README.md) for the canonical dual-channel pattern.

## Naming

- Publishers: `createXxxPublisher(deps): { publish(event: OutboundEvent) }`
