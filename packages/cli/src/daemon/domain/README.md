# Domain layer (daemon module)

Pure business logic: types, pure policy, and stateless orchestration. No I/O, no Convex, no filesystem.

This is the only home for pure policy in the daemon. Keep one domain layer at `domain/`.

## Belongs here

| Subfolder   | Contents                                                          |
| ----------- | ----------------------------------------------------------------- |
| `entities/` | Data types, unions, value objects, small pure helpers             |
| `usecase/`  | One orchestration per file; co-located `export interface XxxPort` |

## Does not belong here

| Kind                                     | Home instead                                                 |
| ---------------------------------------- | ------------------------------------------------------------ |
| `ports/`, `policies/`, `shared/` folders | Co-locate ports in usecase files; inline pure policy helpers |
| Service-local domain folders             | This `domain/` layer. `services/*/domain/` is not allowed.   |
| Convex clients, WS, HTTP                 | `infrastructure/convex/`                                     |
| `machine.json`, process spawn            | `infrastructure/local/`                                      |
| SQLite, outbox                           | `infrastructure/persistence/`                                |
| Wiring, registries                       | `entry/`                                                     |

## Dependency rules

- `entities/` may import `domain/entities/` and type-only `@workspace/shared/domain/*`.
- `usecase/` may import `domain/entities/` and type-only `@workspace/shared/domain/*`.
- Do not import `inbound/`, `infrastructure/`, `services/`, `entry/`, or any bounded slice.
- Do not import `@workspace/backend`, `api.js`, `convex/*`, or `node:*`.
- `domain/native-integration/` is not a separate domain layer. P5 moves `spawn-policy.ts` into `domain/usecase/` and deletes the folder.

## Naming

- Files: `kebab-case.ts`
- Types: `PascalCase`; no `I` prefix
- Use case functions: `camelCase` verb phrases (`deliverAssignedTask`, `openHarnessSession`)

## Pending phases

- P4 moves `services/task-service/domain/` into `domain/usecase/`.
- P5 moves `services/agent-process-service/domain/`, `domain/native-integration/spawn-policy.ts`, and `infrastructure/local/harness/services/spawn-prompt.ts` into this layer, and deletes `domain/native-integration/`.
- P6 moves `services/workspace-service/domain/` into `domain/usecase/`.
- P9 removes the remaining `infrastructure/`, `local-web/`, `node:*`, and backend imports from `domain/`.
