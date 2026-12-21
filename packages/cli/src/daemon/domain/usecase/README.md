# Domain use cases (daemon module)

Stateless orchestration and pure policy. One orchestration per file. Ports are co-located as `export interface XxxPort`.

## Belongs here

- Single-responsibility orchestration (`deliverAssignedTask`, `openHarnessSession`, `reconcileTaskStatuses`)
- `export interface XxxPort` dependency interfaces in the same file
- Pure policy helpers inline (no `policies/` folder)
- Co-located tests: `*.test.ts`

## Does not belong here

| Kind                              | Home instead                        |
| --------------------------------- | ----------------------------------- |
| Long-lived state or lifecycle     | `services/<name>/`                  |
| Convex subscribe loops            | `inbound/`                          |
| Convex mutations                  | `infrastructure/convex/publishers/` |
| Harness SDK implementations       | `infrastructure/local/harness/`     |
| Module-level caches or singletons | Inject the state from `entry/`      |

## Dependency rules

- May import `domain/entities/` and type-only `@workspace/shared/domain/*`.
- Do not import `inbound/`, `infrastructure/`, `services/`, `entry/`, or any bounded slice.
- Do not import Convex, `api.js`, `@workspace/backend`, or `node:*`.

## Port co-location (direct-harness slice)

| Port                    | daemon home                      |
| ----------------------- | -------------------------------- |
| `SessionRepository`     | `open-harness-session.ts`        |
| `OutputRepository`      | `open-harness-session.ts`        |
| `OutputChunk`           | `open-harness-session.ts`        |
| `JournalFactory`        | `open-harness-session.ts`        |
| `SessionJournal`        | `open-harness-session.ts`        |
| `CapabilitiesPublisher` | `update-harness-capabilities.ts` |

## Pending phases

- P2 deletes the pass-through inbound handlers. The real use cases keep their own files.
- P4, P5, and P6 move the service-local policy and the service domain folders into this layer.
- P7 and P8 move the feature orchestration out of `entry/` into this layer.
- P9 replaces the remaining adapter, `local-web/`, `node:*`, and backend imports with ports and local types.
