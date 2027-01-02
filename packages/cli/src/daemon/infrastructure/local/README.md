# Local machine adapters (v2 daemon)

Machine-local configuration and process management — not Convex, not domain logic.

## Belongs here

| File / folder                | Role                                                                |
| ---------------------------- | ------------------------------------------------------------------- |
| `machine-config.ts`          | Port over `infrastructure/machine/storage.ts`                       |
| `process-spawn.ts`           | Port over daemon-start process spawner                              |
| `repository-ledger-store.ts` | Atomic local JSON store for the repository ledger                   |
| `host-power-probe.ts`        | Host battery and AC probe (macOS `pmset`, Linux sysfs, Windows CIM) |
| `harness/`                   | Harness SDK registry + bound direct-harness adapters                |

## Does not belong here

| Kind                                 | Home instead                                    |
| ------------------------------------ | ----------------------------------------------- |
| Remote agent HTTP/SDK service bodies | `daemon/infrastructure/local/harness/services/` |
| Convex                               | `infrastructure/convex/`                        |
| Business rules                       | `domain/usecase/`                               |

## Legacy sources (thin re-exports until U14)

| daemon                              | Legacy shim                        |
| ----------------------------------- | ---------------------------------- |
| `machine-config.ts`                 | (no shim — import daemon directly) |
| `process-spawn.ts`                  | (no shim — import daemon directly) |
| `harness/registry.ts`               | (no shim — import daemon directly) |
| `harness/bound-harness-registry.ts` | (no shim — import daemon directly) |
| `harness/adapters/*`                | (no shim — import daemon directly) |
