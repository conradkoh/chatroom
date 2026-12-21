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

`deepseek-sdk` is direct-harness only: it excludes itself from main-room harness choices with `isMainRoomHarness`, and its `RemoteAgentService` refuses main-room `spawn` and `resumeTurn` with `DIRECT_HARNESS_ONLY_REFUSAL`.

## Registry

- **Agent services** — `../registry.ts` (`initHarnessRegistry`) registers `RemoteAgentService` instances from `daemon/infrastructure/local/harness/services/`.
- **Bound direct harness** — `../bound-harness-registry.ts` (`startBoundHarness`, `createChunkExtractor`, `listInstalledNativeDirectHarnesses`).
