# Infrastructure (daemon module)

Shared outbound and machine-local adapters. **No policy.**

## Placement rule

Use `infrastructure/` when the code adapts an external system or the local machine with no policy, and more than one service uses it. If one service uses the adapter, put it in `services/<name>/infrastructure/`.

## Belongs here

| Subfolder             | Role                                                                                       |
| --------------------- | ------------------------------------------------------------------------------------------ |
| `convex/publishers/`  | Outbound: `OutboundEvent` → Convex mutations                                               |
| `persistence/`        | SQLite write sink + outbox                                                                 |
| `outbox/`             | Outbox adapters and the agent lifecycle wire schema                                        |
| `inbox/`              | Local inbox persistence                                                                    |
| `repository/`         | Repository adapters                                                                        |
| `local/harness/`      | Harness SDK adapters, activity emitter, provider error classification, and gateway routing |
| `local/process/`      | Process spawn, kill, output store, state, and orphan process tracking                      |
| `git/`                | Machine-local git reader and probes                                                        |
| `event-stream/`       | Event-stream adapters                                                                      |
| `socket/`             | Socket helpers                                                                             |
| `session-identity.ts` | Session identity port the outbound adapters read                                           |

## Does not belong here

| Kind                                                       | Home instead                                               |
| ---------------------------------------------------------- | ---------------------------------------------------------- |
| Orchestration, branching policy                            | `domain/usecase/`                                          |
| Convex state feeds, command inbox, and pending-row sources | `inbound/`                                                 |
| Adapters that one service owns                             | `services/<name>/infrastructure/`                          |
| Registry wiring                                            | `entry/inbound-registry.ts`, `entry/publisher-registry.ts` |

## Dependency rules

- May import `domain/entities/` for types only, Convex transport, and Node I/O libraries.
- Must not import `domain/usecase/`, `inbound/`, `services/`, `entry/`, or a bounded slice.
- Reuse `packages/cli/src/infrastructure/incremental-sync/` — do not duplicate transport loops.

## Event flow

- Task discovery transport: the task service consumes the machine task inbox from Convex and periodically reconciles native delivery.

```
Convex → inbound/ → injected handler → domain/usecase/
usecase/ → OutboundEvent → entry/publisher-registry → publishers/ → Convex
```
