# Services layer (daemon module)

Long-lived stateful owners. One folder per service. A service owns state, resources, and a lifecycle. It holds no pure policy.

## Service shape

| Path              | Selection                                                                              |
| ----------------- | -------------------------------------------------------------------------------------- |
| `index.ts`        | Required. The public boundary: `create<Name>Service` and the `<Name>Service` interface |
| `service/`        | Required. The state, timers, queues, watchers, and lifecycle                           |
| `infrastructure/` | Required only when the service has its own adapter                                     |
| `composition/`    | For `agent-process-service` only. It assembles the service from internal components    |

`cli-gateway-service` has no `service/` folder yet. P6 adds it. The empty `task-service/composition/` folder goes away in P4.

## When to create a service

Create a service only for a long-lived stateful owner with a lifecycle.

| If the code...                                                            | Put it in                         |
| ------------------------------------------------------------------------- | --------------------------------- |
| Holds long-lived state, timers, queues, or resources with a lifecycle     | `services/<name>/`                |
| Is a stateless workflow                                                   | `domain/usecase/`                 |
| Adapts an external system with no policy, shared by more than one service | `infrastructure/`                 |
| Adapts an external system with no policy, for one service only            | `services/<name>/infrastructure/` |

## Services in the daemon

| Service                                    | Stateful content                                                                                                                                                          |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `task-service`                             | `TaskInboxState`, feed groups, turn and redelivery maps, watchers and timers, listener fan-out, handoff repository, snapshot store, Convex gateway, native delivery queue |
| `agent-process-service`                    | Slot registry, command queue, per-key promise tails, liveness sweep, respawn and recovery timers, recovery gates, native delivery queue, harness process adapters         |
| `workspace-service`                        | Per-directory monitors, probe loop, debounce scheduler, remote poll queue, file-tree host, outbox adapter, git probes                                                     |
| `chatroom-workspace-configuration-service` | Config map, pending ack set, ack retry timers, reconcile chain, Convex gateway                                                                                            |
| `cli-gateway-service`                      | Gateway entry, handoff log ring, debug state, snapshot store use                                                                                                          |

## Rules

- Do not create `services/<name>/domain/`. Pure policy goes to `domain/usecase/`.
- Do not add a long-lived Convex watch inside a service. Put the watch in `inbound/` and consume the port.
- Do not import `entry/` or a bounded slice. Inject the adapter from `entry/`.
- Keep the service state and lifecycle. Call a use case for the decisions.

## Dependency rules

- May import `domain/`, `inbound/` port and notification types, and `infrastructure/`.
- Must not import `entry/`, `local-web/`, `ai-gateway/`, or `ephemeral/`.

## Pending phases

- P2 moves the service imports away from `entry/` types.
- P3 removes the watches from `agent-config-registry` and `workspace-membership-source`.
- P4 deletes `task-service/domain/` and the empty `task-service/composition/` folder, and moves the policy to `domain/usecase/`.
- P5 deletes `agent-process-service/domain/` and moves the policy to `domain/usecase/`.
- P6 deletes `workspace-service/domain/`, adds `cli-gateway-service/service/`, and moves the policy to `domain/usecase/`.
- P8 removes the remaining `entry/` imports from the services.
