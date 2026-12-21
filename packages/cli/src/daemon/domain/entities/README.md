# Domain entities (daemon module)

Pure data types, unions, value objects, and pure helpers. No side effects.

## Belongs here

- One primary type per file (`kebab-case.ts`)
- Discriminated unions and value objects: `AssignedTask`, `ClaimedMachineCommand`, `CommandInboundEvent`
- Small pure functions (narrowing helpers, validators)

## Does not belong here

| Kind                 | Home instead                                      |
| -------------------- | ------------------------------------------------- |
| Orchestration, ports | `domain/usecase/`                                 |
| Convex DTO mapping   | `infrastructure/convex/publishers/` or `inbound/` |
| Persistence schemas  | `infrastructure/persistence/`                     |
| Backend wire schemas | `infrastructure/` (P9)                            |

## Dependency rules

- May import `domain/entities/` and type-only `@workspace/shared/domain/*`.
- Do not import any daemon layer outside `domain/`.
- Do not import `@workspace/backend`, `api.js`, `convex/*`, or `node:*`.

## Outbound events

`outbound-event.ts` holds the `OutboundEvent` union: the facts a use case asserts. `entry/publisher-registry.ts` routes each member to a publisher. `harness.stream` carries full-granularity stdout and stderr lines for the local-web sink.

## Naming conventions

| Artifact     | Convention         | Example                  |
| ------------ | ------------------ | ------------------------ |
| File         | `kebab-case.ts`    | `assigned-task.ts`       |
| Type         | `PascalCase`       | `AssignedTask`           |
| Union member | `namespace.action` | `'assigned-task.signal'` |

## Single source of truth

Daemon domain entities are the SSOT for CLI daemon types. They must not import from
`@workspace/backend`, `infrastructure/`, `entry/`, or `convex`.

## Pending phases

- P2 adds `claimed-machine-command.ts` and deletes `inbound-event.ts`. The inbound layer imports this type.
- P3 adds the state-feed notification types.
- P7 adds `command-event-types.ts` from `entry/`.
- P9 moves `agent-lifecycle-fact-schema.ts` to `infrastructure/outbox/` and keeps local pure `AgentLifecycleFact`, `AgentStopReason`, and `StopReason` types here.
