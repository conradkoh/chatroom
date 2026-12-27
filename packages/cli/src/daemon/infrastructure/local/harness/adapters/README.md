# Harness adapters (daemon local)

Direct-harness SDK adapters — bound harness implementations for native direct harness names (`claude-sdk`, `cursor-sdk`, `deepseek-sdk`, `opencode-sdk`, `pi-sdk`).

## Harness requirements

Every new harness must supply both halves:

- A direct-harness adapter in this folder (`BoundHarness` / `DirectHarnessSession`).
- A main-room `RemoteAgentService` in `../services/`.

A harness that supports only one session mode is a bug. Follow [`../DIRECT_HARNESS_IMPLEMENTATION_GUIDE.md`](../DIRECT_HARNESS_IMPLEMENTATION_GUIDE.md) and [`../services/HARNESS_GUIDE.md`](../services/HARNESS_GUIDE.md).

Every new adapter must also integrate with the local AI Gateway where the SDK supports a custom base URL or provider declaration. List `chatroom-local-ai-gateway` models in `listProviders()` while active routing exists. Call `assertGatewayModelSelection()` before a session opens. Follow [`../gateway-routing/selection.ts`](../gateway-routing/selection.ts).

`codex-sdk` and `antigravity-sdk` have no direct-harness adapter. `claude-sdk` and `cursor-sdk` have no local AI Gateway integration. These gaps are existing limitations. They do not meet the requirements for a new harness.

## Layout

| Subfolder       | Provider   |
| --------------- | ---------- |
| `claude-sdk/`   | Claude SDK |
| `cursor-sdk/`   | Cursor SDK |
| `deepseek-sdk/` | DeepSeek   |
| `opencode-sdk/` | OpenCode   |
| `pi-sdk/`       | Pi SDK     |

`shared-chunk-extractor.ts` — default chunk extractor for normalized `message.part.delta` events.

`deepseek-sdk` serves main-room agents and direct-harness sessions through the same `DeepseekSdkHarness` and `DeepseekSdkSession` runtime. A main-room `RemoteAgentService.spawn()` starts one `dsh --profile sdk` child with the role persona patch and the `workspace-write` preset, then answers a widening `approval/request` with `allowed-once`. `resumeTurn()` sends task text through `session/prompt`, and `stop()` ends the child through protocol `shutdown`. Direct-harness sessions keep their current behavior.

## Registry

- **Agent services** — `../registry.ts` (`initHarnessRegistry`) registers `RemoteAgentService` instances from `daemon/infrastructure/local/harness/services/`.
- **Bound direct harness** — `../bound-harness-registry.ts` (`startBoundHarness`, `createChunkExtractor`, `listInstalledNativeDirectHarnesses`).
