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

- May import `domain/entities/`, other `domain/usecase/` modules, `@workspace/shared/domain/*`, the pure `effect` library, and pure CLI `utils/` helpers (`error-message.ts`, `format-timestamp.ts`).
- Do not import `inbound/`, `infrastructure/`, `services/`, `entry/`, or any bounded slice.
- Do not import Convex, `api.js`, `@workspace/backend`, or `node:*`.

## Port co-location (direct-harness slice)

| Port                                                               | daemon home                                            |
| ------------------------------------------------------------------ | ------------------------------------------------------ |
| `SessionRepository`                                                | `open-harness-session.ts`                              |
| `OutputRepository`                                                 | `open-harness-session.ts`                              |
| `OutputChunk`                                                      | `open-harness-session.ts`                              |
| `JournalFactory`                                                   | `open-harness-session.ts`                              |
| `SessionJournal`                                                   | `open-harness-session.ts`                              |
| `CapabilitiesPublisher`                                            | `update-harness-capabilities.ts`                       |
| `ModelRefreshEnv`                                                  | `refresh-models.ts`                                    |
| `CommandRunBackendPort`, `CommandRunProcessPort`                   | `handle-command-run.ts`                                |
| `ObservedRunsFeedPort`, `ObservedRunsState`                        | `observe-command-runs.ts`                              |
| `RestartLifecyclePort`, `RestartAuditPort`, `RestartRoleStatePort` | `restart-orchestrator.ts`                              |
| `EventStreamSubscriberPort`, `LogStreamSubscriberPort`             | `subscribe-event-stream.ts`, `subscribe-log-stream.ts` |
| `GitCloneRunnerPort`                                               | `run-git-clone-job.ts`                                 |
| `MachineBackupPorts`                                               | `machine-backup-service.ts`                            |

Shared pure reader and record shapes (`LogHistoryReader`, `HarnessStreamReader`, `FileStat`, `DirFile`) live in `domain/entities/` so adapters can implement them without importing `domain/usecase/`.
