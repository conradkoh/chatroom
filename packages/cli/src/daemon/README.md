# Daemon module

Canonical home for all machine daemon code within the CLI.

**Root:** `packages/cli/src/daemon/`

---

## Purpose

The `daemon/` module is the **sole daemon runtime**: `daemon-start/index.ts` delegates to `startDaemon`, which runs persistence, local-web, Convex subscribers, and `createDaemonRuntime`. Legacy `daemon-start/` retains handlers, drains, and thin re-export shims.

---

## Layer diagram

```
local-web/          ← localhost UI (harness stream sink)
    ↑
entry/              ← composition root (start-daemon, registries, event-router)
    ↑
services/           ← daemon services (consume inbound state-feed ports)
    ↑
inbound/            ← Convex inbound sources (state feeds, command inbox)
    ↑
infrastructure/     ← Convex subscribers/publishers, local adapters, persistence
    ↑
domain/usecase/     ← orchestration (ports co-located per file)
    ↑
domain/entities/    ← pure types + event registries
```

---

## Dependency rules

| Layer              | May import                                                                |
| ------------------ | ------------------------------------------------------------------------- |
| `domain/entities/` | Nothing outside `domain/entities/`                                        |
| `domain/usecase/`  | `domain/entities/` only                                                   |
| `inbound/`         | `domain/entities/` (normalization types only) and Convex transport        |
| `infrastructure/`  | `domain/entities/` (normalization types only)                             |
| `services/`        | `domain/`, `infrastructure/`, and `inbound/` ports and notification types |
| `entry/`           | `domain/`, `infrastructure/`, `inbound/`                                  |
| `local-web/`       | `entry/` (stream hub), `infrastructure/persistence/`                      |

`inbound/` must not import `services/` or `entry/`. `entry/` constructs `inbound/`
sources and injects their handlers.

---

## Entry cutover

`commands/machine/daemon-start/index.ts` → `startDaemon()` in `entry/start-daemon.ts`.

---

## Further reading

- [entry/README.md](./entry/README.md) — composition root files
- [inbound/README.md](./inbound/README.md) — inbound sources and handler contract
- [domain/usecase/README.md](./domain/usecase/README.md) — use case map
- [ai-gateway/README.md](./ai-gateway/README.md) — local AI Gateway slice boundaries
