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
| Backend wire schemas | `infrastructure/outbox/`                          |

## Dependency rules

- May import `domain/entities/` and `@workspace/shared/domain/*`.
- Do not import any daemon layer outside `domain/`.
- Do not import `@workspace/backend`, `api.js`, `convex/*`, or `node:*`.
- Shared pure reader and record shapes (`LogHistoryReader`, `HarnessStreamReader`, `FileStat`) live here so adapters can implement them without importing `domain/usecase/`.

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
