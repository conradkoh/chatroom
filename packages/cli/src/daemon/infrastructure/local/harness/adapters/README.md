# Harness adapters (daemon local)

Direct-harness SDK adapters — bound harness implementations for native direct harness names (`claude-sdk`, `cursor-sdk`, `deepseek-sdk`, `opencode-sdk`, `pi-sdk`).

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
