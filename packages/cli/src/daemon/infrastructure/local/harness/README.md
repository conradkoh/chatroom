# Harness SDK (daemon local infrastructure)

Harness provider code for native direct harness adapters and process lifecycle.

## Harness requirements

Every new harness must support both session modes:

- **Direct-harness sessions:** implement `BoundHarness` and `DirectHarnessSession` under `adapters/<name>/`. Follow [DIRECT_HARNESS_IMPLEMENTATION_GUIDE.md](./DIRECT_HARNESS_IMPLEMENTATION_GUIDE.md).
- **Main-room team sessions:** implement `RemoteAgentService` under `services/<name>/`. Follow [services/HARNESS_GUIDE.md](./services/HARNESS_GUIDE.md).
- **Local AI Gateway:** integrate with `gateway-routing/` where the SDK supports a custom base URL or provider declaration. List the gateway models in `listProviders()` and `listModels()`. Follow [gateway-routing/selection.ts](./gateway-routing/selection.ts) and the [AI Gateway README](../../../ai-gateway/README.md).

A harness that supports only one session mode is a bug. A harness that omits gateway integration its SDK can support is also a bug.

`codex-sdk` and `antigravity-sdk` have no direct-harness adapter. `claude-sdk`, `cursor-sdk`, `codex-sdk`, and `antigravity-sdk` have no local AI Gateway integration. These gaps are existing limitations. They do not meet the requirements for a new harness.

## Layout

```
harness/
  registry.ts           ← init-registry.ts (provider registration)
  bound-harness-registry.ts ← start/stop bound harness processes
  spawning/             ← harness-spawning/ (process lifecycle)
  adapters/             ← cursor-sdk/, claude-sdk/, pi-sdk/, opencode-sdk/, …
  README.md
```

## Belongs here

- Provider-specific SDK adapters (cursor, claude, pi, opencode, …)
- Stream normalization → `OutboundEvent` type `harness.stream`
- Spawn/kill/restart harness processes

## Does not belong here

| Kind                     | Home instead                                            |
| ------------------------ | ------------------------------------------------------- |
| Session orchestration    | `domain/usecase/open-harness-session.ts`, etc.          |
| Convex session mutations | `infrastructure/convex/publishers/session-lifecycle.ts` |
| UI log viewer            | `local-web/client/`                                     |

## Adapters subfolder

See [adapters/README.md](./adapters/README.md) — one subfolder per provider.

## Agent services

`RemoteAgentService` implementations live in `packages/cli/src/daemon/infrastructure/local/harness/services/`. The harness registry in this module binds those services to direct-harness names at startup.
